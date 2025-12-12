import * as cdk from 'aws-cdk-lib';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as ecr from 'aws-cdk-lib/aws-ecr';
import * as ecs from 'aws-cdk-lib/aws-ecs';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as logs from 'aws-cdk-lib/aws-logs';
import { Construct } from 'constructs';

export interface EcsEcrStackProps extends cdk.StackProps {
  ecrRepositoryName: string;
  environment: string;
}

export class EcsEcrStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props: EcsEcrStackProps) {
    super(scope, id, props);

    // VPC with DNS support enabled
    const vpc = new ec2.Vpc(this, 'MainVpc', {
      ipAddresses: ec2.IpAddresses.cidr('10.0.0.0/16'),
      enableDnsHostnames: true,
      enableDnsSupport: true,
      maxAzs: 2,
      subnetConfiguration: [
        {
          cidrMask: 24,
          name: 'Public',
          subnetType: ec2.SubnetType.PUBLIC,
        },
        {
          cidrMask: 24,
          name: 'Private',
          subnetType: ec2.SubnetType.PRIVATE_ISOLATED, // No NAT gateway
        },
      ],
    });

    // Security group for VPC endpoints
    const vpcEndpointsSecurityGroup = new ec2.SecurityGroup(this, 'VpcEndpointsSecurityGroup', {
      vpc,
      description: 'Security group for VPC endpoints',
      allowAllOutbound: true,
    });

    vpcEndpointsSecurityGroup.addIngressRule(
      ec2.Peer.ipv4(vpc.vpcCidrBlock),
      ec2.Port.tcp(443),
      'Allow inbound HTTPS from VPC'
    );

    // Security group for ECS tasks
    const ecsTasksSecurityGroup = new ec2.SecurityGroup(this, 'EcsTasksSecurityGroup', {
      vpc,
      description: 'Security group for ECS tasks',
      allowAllOutbound: false,
    });

    ecsTasksSecurityGroup.addIngressRule(
      ec2.Peer.ipv4(vpc.vpcCidrBlock),
      ec2.Port.tcp(80),
      'Allow inbound HTTP for web services'
    );

    ecsTasksSecurityGroup.addEgressRule(
      ec2.Peer.ipv4(vpc.vpcCidrBlock),
      ec2.Port.tcp(443),
      'Allow outbound HTTPS to VPC endpoints'
    );

    ecsTasksSecurityGroup.addEgressRule(
      ec2.Peer.ipv4(vpc.vpcCidrBlock),
      ec2.Port.tcp(53),
      'Allow outbound DNS TCP'
    );

    ecsTasksSecurityGroup.addEgressRule(
      ec2.Peer.ipv4(vpc.vpcCidrBlock),
      ec2.Port.udp(53),
      'Allow outbound DNS UDP'
    );

    // VPC Endpoints for ECR access
    const ecrApiEndpoint = new ec2.InterfaceVpcEndpoint(this, 'EcrApiEndpoint', {
      vpc,
      service: ec2.InterfaceVpcEndpointAwsService.ECR,
      subnets: {
        subnetType: ec2.SubnetType.PRIVATE_ISOLATED,
      },
      securityGroups: [vpcEndpointsSecurityGroup],
      privateDnsEnabled: true,
    });

    const ecrDkrEndpoint = new ec2.InterfaceVpcEndpoint(this, 'EcrDkrEndpoint', {
      vpc,
      service: ec2.InterfaceVpcEndpointAwsService.ECR_DOCKER,
      subnets: {
        subnetType: ec2.SubnetType.PRIVATE_ISOLATED,
      },
      securityGroups: [vpcEndpointsSecurityGroup],
      privateDnsEnabled: true,
    });

    // S3 Gateway Endpoint for ECR layers
    const s3Endpoint = new ec2.GatewayVpcEndpoint(this, 'S3Endpoint', {
      vpc,
      service: ec2.GatewayVpcEndpointAwsService.S3,
      subnets: [
        {
          subnetType: ec2.SubnetType.PRIVATE_ISOLATED,
        },
      ],
    });

    // Add S3 policy for ECR layer access
    s3Endpoint.addToPolicy(
      new iam.PolicyStatement({
        principals: [new iam.AnyPrincipal()],
        actions: ['s3:GetObject'],
        resources: [`arn:aws:s3:::prod-${this.region}-starport-layer-bucket/*`],
      })
    );

    // CloudWatch Logs VPC Endpoint
    const logsEndpoint = new ec2.InterfaceVpcEndpoint(this, 'LogsEndpoint', {
      vpc,
      service: ec2.InterfaceVpcEndpointAwsService.CLOUDWATCH_LOGS,
      subnets: {
        subnetType: ec2.SubnetType.PRIVATE_ISOLATED,
      },
      securityGroups: [vpcEndpointsSecurityGroup],
      privateDnsEnabled: true,
    });

    // ECR Repository
    const ecrRepository = new ecr.Repository(this, 'AppRepository', {
      repositoryName: props.ecrRepositoryName,
      imageScanOnPush: true,
      imageTagMutability: ecr.TagMutability.MUTABLE,
      lifecycleRules: [
        {
          rulePriority: 1,
          description: 'Keep last 10 images',
          tagStatus: ecr.TagStatus.TAGGED,
          tagPrefixList: ['v'],
          maxImageCount: 10,
        },
        {
          rulePriority: 2,
          description: 'Delete untagged images older than 1 day',
          tagStatus: ecr.TagStatus.UNTAGGED,
          maxImageAge: cdk.Duration.days(1),
        },
      ],
    });

    // ECS Task Execution Role
    const ecsTaskExecutionRole = new iam.Role(this, 'EcsTaskExecutionRole', {
      assumedBy: new iam.ServicePrincipal('ecs-tasks.amazonaws.com'),
      managedPolicies: [
        iam.ManagedPolicy.fromAwsManagedPolicyName('service-role/AmazonECSTaskExecutionRolePolicy'),
      ],
    });

    // Custom ECR access policy
    const ecrAccessPolicy = new iam.Policy(this, 'EcrAccessPolicy', {
      statements: [
        new iam.PolicyStatement({
          actions: [
            'ecr:BatchCheckLayerAvailability',
            'ecr:GetDownloadUrlForLayer',
            'ecr:BatchGetImage',
            'ecr:GetAuthorizationToken',
          ],
          resources: [ecrRepository.repositoryArn, '*'],
        }),
      ],
    });

    ecsTaskExecutionRole.attachInlinePolicy(ecrAccessPolicy);

    // ECS Task Role
    const ecsTaskRole = new iam.Role(this, 'EcsTaskRole', {
      assumedBy: new iam.ServicePrincipal('ecs-tasks.amazonaws.com'),
    });

    // ECS Cluster
    const ecsCluster = new ecs.Cluster(this, 'MainCluster', {
      vpc,
      clusterName: `${props.ecrRepositoryName}-cluster`,
    });

    // CloudWatch Log Group
    const logGroup = new logs.LogGroup(this, 'EcsLogGroup', {
      logGroupName: `/ecs/${props.ecrRepositoryName}-app`,
      retention: logs.RetentionDays.ONE_WEEK,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    // ECS Task Definition
    const taskDefinition = new ecs.FargateTaskDefinition(this, 'AppTaskDefinition', {
      family: `${props.ecrRepositoryName}-app`,
      cpu: 256,
      memoryLimitMiB: 512,
      executionRole: ecsTaskExecutionRole,
      taskRole: ecsTaskRole,
    });

    // Container Definition
    const container = taskDefinition.addContainer('nginx-container', {
      image: ecs.ContainerImage.fromEcrRepository(ecrRepository, 'nginx-alpine'),
      essential: true,
      logging: ecs.LogDrivers.awsLogs({
        streamPrefix: 'ecs',
        logGroup,
      }),
      environment: {
        NGINX_PORT: '80',
      },
      healthCheck: {
        command: ['CMD-SHELL', 'curl -f http://localhost/ || exit 1'],
        interval: cdk.Duration.seconds(30),
        timeout: cdk.Duration.seconds(5),
        retries: 3,
        startPeriod: cdk.Duration.seconds(60),
      },
    });

    container.addPortMappings({
      containerPort: 80,
      protocol: ecs.Protocol.TCP,
    });

    // ECS Service
    const ecsService = new ecs.FargateService(this, 'AppService', {
      cluster: ecsCluster,
      taskDefinition,
      serviceName: 'nginx-web-service',
      desiredCount: 1,
      vpcSubnets: {
        subnetType: ec2.SubnetType.PRIVATE_ISOLATED,
      },
      securityGroups: [ecsTasksSecurityGroup],
      assignPublicIp: false,
      maxHealthyPercent: 200,
      minHealthyPercent: 50,
      circuitBreaker: {
        enable: true,
        rollback: true,
      },
      healthCheckGracePeriod: cdk.Duration.seconds(60),
    });

    // Debug Task Definition
    const debugTaskDefinition = new ecs.FargateTaskDefinition(this, 'DebugTaskDefinition', {
      family: 'debug-dns',
      cpu: 256,
      memoryLimitMiB: 512,
      executionRole: ecsTaskExecutionRole,
      taskRole: ecsTaskRole,
    });

    // Debug Log Group
    const debugLogGroup = new logs.LogGroup(this, 'DebugLogGroup', {
      logGroupName: '/ecs/debug-dns',
      retention: logs.RetentionDays.ONE_DAY,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    debugTaskDefinition.addContainer('debug-container', {
      image: ecs.ContainerImage.fromRegistry('busybox:latest'),
      essential: true,
      command: [
        'sh',
        '-c',
        `echo 'Testing DNS resolution:' && nslookup dkr.ecr.${this.region}.amazonaws.com && echo 'Testing ECR API:' && nslookup api.ecr.${this.region}.amazonaws.com && echo 'Testing connectivity to VPC endpoints:' && nc -zv 10.0.10.5 443 && nc -zv 10.0.11.92 443 && sleep 300`,
      ],
      logging: ecs.LogDrivers.awsLogs({
        streamPrefix: 'ecs',
        logGroup: debugLogGroup,
      }),
    });

    // Outputs
    new cdk.CfnOutput(this, 'EcrRepositoryUrl', {
      description: 'ECR repository URL',
      value: ecrRepository.repositoryUri,
    });

    new cdk.CfnOutput(this, 'EcsTaskExecutionRoleArn', {
      description: 'ECS Task Execution Role ARN',
      value: ecsTaskExecutionRole.roleArn,
    });

    new cdk.CfnOutput(this, 'EcsTaskRoleArn', {
      description: 'ECS Task Role ARN',
      value: ecsTaskRole.roleArn,
    });

    // Tag all resources
    cdk.Tags.of(this).add('Environment', props.environment);
    cdk.Tags.of(ecrRepository).add('Name', props.ecrRepositoryName);
  }
}