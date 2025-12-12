# ECS ECR CDK Stack

This AWS CDK project recreates the Terraform infrastructure for ECS tasks accessing private ECR repositories via VPC endpoints.

## Architecture

- **VPC**: 10.0.0.0/16 with DNS support enabled
- **Subnets**: 2 public subnets and 2 private isolated subnets (no NAT gateway)
- **VPC Endpoints**: ECR API, ECR Docker, S3 Gateway, and CloudWatch Logs
- **ECR Repository**: Private repository with lifecycle policies
- **ECS**: Fargate cluster with nginx service and debug task
- **Security Groups**: Properly configured for VPC endpoint access

## Prerequisites

- Node.js 18+
- AWS CLI configured
- pnpm installed (`npm install -g pnpm`)
- AWS CDK CLI installed (`pnpm add -g aws-cdk`)

## Setup

1. Install dependencies:
```bash
pnpm install
```

2. Bootstrap CDK (first time only):
```bash
pnpm cdk bootstrap
```

## Configuration

You can configure the stack using CDK context or environment variables:

- `awsRegion`: AWS region (default: us-east-1)
- `ecrRepositoryName`: ECR repository name (default: my-app)
- `environment`: Environment name (default: production)

### Using CDK Context

```bash
pnpm cdk deploy -c awsRegion=us-west-2 -c ecrRepositoryName=my-custom-app -c environment=staging
```

### Using Environment Variables

```bash
export AWS_REGION=us-west-2
pnpm cdk deploy
```

## Deployment

1. Build the project:
```bash
pnpm build
```

2. Deploy the stack:
```bash
pnpm cdk deploy
```

3. To destroy the stack:
```bash
pnpm cdk destroy
```

## Key Features

### VPC Endpoints Configuration
- **ECR API Endpoint**: For ECR API calls
- **ECR Docker Endpoint**: For Docker registry operations
- **S3 Gateway Endpoint**: For ECR layer storage access with specific bucket policy
- **CloudWatch Logs Endpoint**: For ECS logging

### Security Groups
- **VPC Endpoints SG**: Allows HTTPS inbound from VPC CIDR
- **ECS Tasks SG**: Allows HTTP inbound and HTTPS/DNS outbound to VPC endpoints

### ECR Repository
- Image scanning enabled
- Lifecycle policies for image retention
- Mutable image tags

### ECS Configuration
- Fargate launch type
- Private subnets with no internet access
- Circuit breaker deployment configuration
- Health checks and logging

## Differences from Terraform

1. **Subnet Configuration**: CDK automatically creates route tables and associations
2. **VPC Endpoints**: Uses CDK's higher-level constructs for endpoint creation
3. **IAM Roles**: Leverages CDK's built-in role creation patterns
4. **Tagging**: Uses CDK's tagging system for consistent resource tagging

## Testing

The stack includes a debug task definition that can be used to test DNS resolution and VPC endpoint connectivity:

```bash
# Run the debug task manually through AWS Console or CLI
aws ecs run-task --cluster <cluster-name> --task-definition debug-dns --launch-type FARGATE --network-configuration "awsvpcConfiguration={subnets=[<subnet-ids>],securityGroups=[<sg-id>],assignPublicIp=DISABLED}"
```

## Outputs

- `EcrRepositoryUrl`: ECR repository URI
- `EcsTaskExecutionRoleArn`: Task execution role ARN
- `EcsTaskRoleArn`: Task role ARN