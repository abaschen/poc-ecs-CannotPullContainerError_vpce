# ECS ECR VPC Endpoints Issue Analysis

## Problem Summary

ECS Fargate tasks are unable to pull container images from a private ECR repository when using VPC endpoints for private connectivity. Tasks fail with `CannotPullContainerError` and DNS resolution timeouts to public IPs instead of using VPC endpoint private IPs.

## Error Details

```
CannotPullContainerError: The task cannot pull 123456789012.dkr.ecr.us-east-1.amazonaws.com/my-app:nginx-alpine 
from the registry. There is a connection issue between the task and the registry. Check your task network configuration. 
: failed to copy: httpReadSeeker: failed open: failed to do request: 
Get 123456789012.dkr.ecr.us-east-1.amazonaws.com/my-app:nginx-alpine: dial tcp 52.217.135.66:443: i/o timeout
```

## Root Cause Analysis

### Issue: DNS Resolution Conflict

The primary issue is a **conflicting DNS domain** in the VPC that prevents proper VPC endpoint DNS resolution:

```
Error: creating EC2 VPC Endpoint (com.amazonaws.us-east-1.ecr.dkr): 
private-dns-enabled cannot be set because there is already a conflicting DNS domain 
for *.dkr.ecr.us-east-1.amazonaws.com in the VPC vpc-0123456789abcdef0
```

### Expected vs Actual Behavior

**Expected:**
- ECR URLs should resolve to VPC endpoint private IPs (e.g., 10.0.10.5, 10.0.11.92)
- Traffic should flow through AWS PrivateLink without internet access

**Actual:**
- ECR URLs resolve to public IPs (e.g., 52.217.135.66, 16.15.186.147)
- Tasks attempt to connect via internet, which fails due to no NAT gateway

## Infrastructure Configuration

### ✅ Correctly Configured Components

1. **VPC Settings**
   - DNS support: `enableDnsSupport = true`
   - DNS hostnames: `enableDnsHostnames = true`
   - DHCP options: `AmazonProvidedDNS`

2. **VPC Endpoints Created**
   - ECR API: `com.amazonaws.us-east-1.ecr.api`
   - ECR DKR: `com.amazonaws.us-east-1.ecr.dkr` 
   - S3 Gateway: `com.amazonaws.us-east-1.s3`
   - CloudWatch Logs: `com.amazonaws.us-east-1.logs`

3. **Security Groups**
   - VPC endpoints SG: Allows inbound HTTPS (443) from VPC CIDR + all outbound
   - ECS tasks SG: Allows outbound HTTPS (443) and DNS (53) to VPC CIDR

4. **Route Tables**
   - Private subnets associated with S3 gateway endpoint
   - No internet routes (VPC endpoints only)

5. **IAM Permissions**
   - ECS task execution role with ECR permissions
   - Custom ECR access policy attached

### ❌ Problematic Configuration

1. **DNS Conflict**
   - Stale DNS configuration preventing `private_dns_enabled = true`
   - Route 53 private hosted zones may have conflicting entries

2. **VPC Endpoint Policies**
   - Initially used custom restrictive policies instead of default full access

## Attempted Solutions

### 1. Security Group Fixes ✅
- **Issue**: VPC endpoints security group had no egress rules
- **Fix**: Added `egress { from_port = 0, to_port = 0, protocol = "-1", cidr_blocks = ["0.0.0.0/0"] }`
- **Result**: Critical fix, but DNS issue persisted

### 2. Policy Alignment ✅
- **Issue**: Custom VPC endpoint policies may interfere with DNS resolution
- **Fix**: Removed custom policies to use AWS default full access policies
- **Result**: Aligned with AWS documentation, but DNS issue persisted

### 3. S3 Policy Correction ✅
- **Issue**: S3 gateway endpoint policy didn't match AWS documentation exactly
- **Fix**: Used exact policy format from AWS docs: `arn:aws:s3:::prod-us-east-1-starport-layer-bucket/*`
- **Result**: Proper S3 access, but DNS issue persisted

### 4. VPC Endpoint Recreation ❌
- **Issue**: Attempted to recreate VPC endpoints to clear stale DNS
- **Fix**: `terraform destroy` and `terraform apply` of VPC endpoints
- **Result**: Hit DNS conflict error preventing recreation

## DNS Resolution Flow

```mermaid
sequenceDiagram
    participant ECS as ECS Task
    participant DNS as VPC DNS Resolver
    participant R53 as Route 53 Private Zones
    participant VPCe as VPC Endpoints
    participant ECR as ECR Registry
    
    Note over ECS,ECR: Current Broken Flow
    ECS->>DNS: Resolve 123456789012.dkr.ecr.us-east-1.amazonaws.com
    DNS->>R53: Query private hosted zones
    R53-->>DNS: ❌ Conflicting DNS domain
    DNS-->>ECS: ❌ Returns public IP (52.217.135.66)
    ECS->>ECR: ❌ Attempt connection to public IP
    ECR-->>ECS: ❌ Timeout (no internet access)
    
    Note over ECS,ECR: Expected Working Flow
    ECS->>DNS: Resolve 123456789012.dkr.ecr.us-east-1.amazonaws.com
    DNS->>R53: Query private hosted zones
    R53->>VPCe: ✅ Route to VPC endpoint
    VPCe-->>DNS: ✅ Return private IP (10.0.10.5)
    DNS-->>ECS: ✅ Private IP resolved
    ECS->>VPCe: ✅ Connect via PrivateLink
    VPCe->>ECR: ✅ Forward to ECR service
    ECR-->>VPCe: ✅ Image data
    VPCe-->>ECS: ✅ Image pulled successfully
```

## Current Status

### Infrastructure State
- ✅ VPC, subnets, security groups, IAM roles configured correctly
- ✅ S3 gateway endpoint working with proper policy
- ✅ ECR API endpoint created successfully
- ❌ ECR DKR endpoint cannot be created due to DNS conflict
- ❌ ECS tasks still resolving ECR URLs to public IPs

### DNS Conflict Details
```bash
aws route53 list-hosted-zones-by-vpc --vpc-id vpc-0123456789abcdef0 --vpc-region us-east-1
```

Shows private hosted zones exist for:
- `api.ecr.us-east-1.amazonaws.com` ✅
- `logs.us-east-1.amazonaws.com` ✅
- Missing: `dkr.ecr.us-east-1.amazonaws.com` ❌

## Required Resolution Steps

### 1. Clear DNS Conflict
The VPC has a conflicting DNS domain that prevents enabling private DNS on the ECR DKR endpoint. This needs to be resolved by:

- Identifying and removing stale Route 53 private hosted zone entries
- Clearing any cached DNS configurations in the VPC
- Potentially recreating the VPC if DNS conflicts persist

### 2. Enable Private DNS
Once DNS conflict is resolved:
```hcl
resource "aws_vpc_endpoint" "ecr_dkr" {
  private_dns_enabled = true  # This currently fails
  # ... other configuration
}
```

### 3. Verify DNS Resolution
After VPC endpoints are properly configured, verify that:
```bash
# Should resolve to private IPs (10.0.x.x)
nslookup 123456789012.dkr.ecr.us-east-1.amazonaws.com
nslookup dkr.ecr.us-east-1.amazonaws.com
```

## Architecture Overview

```mermaid
graph TB
    subgraph VPC["VPC (10.0.0.0/16)"]
        subgraph AZ1["Availability Zone 1a"]
            subgraph PrivSub1["Private Subnet<br/>10.0.10.0/24"]
                ECS1["ECS Tasks"]
                ECRAPI["VPC Endpoint<br/>ECR API<br/>10.0.10.83"]
                ECRDKR1["VPC Endpoint<br/>ECR DKR<br/>10.0.10.5"]
            end
        end
        
        subgraph AZ2["Availability Zone 1b"]
            subgraph PrivSub2["Private Subnet<br/>10.0.11.0/24"]
                ECS2["ECS Tasks"]
                ECRAPI2["VPC Endpoint<br/>ECR API<br/>10.0.11.11"]
                ECRDKR2["VPC Endpoint<br/>ECR DKR<br/>10.0.11.92"]
            end
        end
        
        S3GW["S3 Gateway Endpoint<br/>(Route Table Integration)"]
        
        ECS1 -.->|"❌ Resolves to Public IP<br/>52.217.135.66:443"| PublicDNS["Public DNS Resolution"]
        ECS2 -.->|"❌ Resolves to Public IP"| PublicDNS
        
        ECS1 -->|"✅ Should resolve to<br/>Private IP 10.0.10.5"| ECRDKR1
        ECS2 -->|"✅ Should resolve to<br/>Private IP 10.0.11.92"| ECRDKR2
    end
    
    subgraph AWS["AWS Services"]
        ECR["ECR Registry<br/>123456789012.dkr.ecr.us-east-1.amazonaws.com"]
        S3["S3 Buckets<br/>(Image Layers)"]
        CW["CloudWatch Logs"]
    end
    
    ECRAPI -.->|PrivateLink| ECR
    ECRAPI2 -.->|PrivateLink| ECR
    ECRDKR1 -.->|PrivateLink| ECR
    ECRDKR2 -.->|PrivateLink| ECR
    S3GW -.->|PrivateLink| S3
    
    PublicDNS -.->|"❌ Timeout<br/>No Internet Access"| ECR
    
    classDef errorPath stroke:#ff0000,stroke-width:3px,stroke-dasharray: 5 5
    classDef successPath stroke:#00ff00,stroke-width:2px
    classDef problemNode fill:#ffcccc
    
    class PublicDNS,ECS1,ECS2 problemNode
    class ECRDKR1,ECRDKR2 successPath
```

## Files Structure

```
├── README.md                 # This documentation
├── .gitignore               # Terraform gitignore
├── provider.tf              # AWS provider configuration
├── variables.tf             # Terraform variables
├── networking.tf            # VPC, subnets, security groups
├── vpc-endpoints.tf         # VPC endpoints configuration
├── ecr-ecs-access.tf       # ECS cluster, task definition, service
└── debug-task.tf           # Debug task for DNS testing
```

## Troubleshooting Flowchart

```mermaid
flowchart TD
    Start([ECS Task Cannot Pull ECR Image]) --> CheckDNS{Check DNS Resolution}
    
    CheckDNS -->|Public IP| DNSIssue[DNS Resolution Issue]
    CheckDNS -->|Private IP| CheckSG{Check Security Groups}
    
    DNSIssue --> CheckVPCE{VPC Endpoints Exist?}
    CheckVPCE -->|No| CreateVPCE[Create VPC Endpoints]
    CheckVPCE -->|Yes| CheckPrivateDNS{Private DNS Enabled?}
    
    CheckPrivateDNS -->|No| EnableDNS[Enable Private DNS]
    CheckPrivateDNS -->|Yes| CheckConflict{DNS Conflict Error?}
    
    CheckConflict -->|Yes| ClearConflict[Clear DNS Conflict<br/>- Check Route 53 zones<br/>- Remove stale entries<br/>- Recreate VPC endpoints]
    CheckConflict -->|No| CheckR53[Check Route 53<br/>Private Hosted Zones]
    
    CheckSG -->|Blocked| FixSG[Fix Security Groups<br/>- Allow 443 inbound to VPC endpoints<br/>- Allow 443 outbound from ECS tasks]
    CheckSG -->|OK| CheckIAM{Check IAM Permissions}
    
    CheckIAM -->|Missing| FixIAM[Fix IAM Permissions<br/>- ECR pull permissions<br/>- Task execution role]
    CheckIAM -->|OK| CheckS3{S3 Gateway Endpoint?}
    
    CheckS3 -->|Missing| CreateS3[Create S3 Gateway Endpoint<br/>with proper policy]
    CheckS3 -->|OK| Success[✅ Should Work]
    
    CreateVPCE --> EnableDNS
    EnableDNS --> CheckConflict
    ClearConflict --> Success
    CheckR53 --> Success
    FixSG --> CheckIAM
    FixIAM --> CheckS3
    CreateS3 --> Success
    
    classDef errorNode fill:#ffcccc
    classDef successNode fill:#ccffcc
    classDef actionNode fill:#ffffcc
    
    class DNSIssue,CheckConflict errorNode
    class Success successNode
    class ClearConflict,CreateVPCE,EnableDNS,FixSG,FixIAM,CreateS3 actionNode
```

## Next Steps

1. **Resolve DNS Conflict**: Clear the conflicting DNS domain in the VPC
2. **Recreate ECR DKR Endpoint**: With `private_dns_enabled = true`
3. **Test DNS Resolution**: Verify ECR URLs resolve to private IPs
4. **Deploy ECS Service**: Test container image pull from ECR
5. **Monitor**: Ensure tasks start successfully without public IP attempts

## References

- [AWS ECR VPC Endpoints Documentation](https://docs.aws.amazon.com/AmazonECR/latest/userguide/vpc-endpoints.html)
- [ECS Task Pull Issues Troubleshooting](https://repost.aws/knowledge-center/ecs-pull-container-api-error-ecr)
- [VPC Endpoints DNS Resolution](https://docs.aws.amazon.com/vpc/latest/privatelink/vpce-interface.html#vpce-private-dns)