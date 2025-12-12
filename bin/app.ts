#!/usr/bin/env node
import 'source-map-support/register';
import * as cdk from 'aws-cdk-lib';
import { EcsEcrStack } from '../lib/ecs-ecr-stack';

const app = new cdk.App();

// Get configuration from context or environment variables
const awsRegion = app.node.tryGetContext('awsRegion') || process.env.AWS_REGION || 'us-east-1';
const ecrRepositoryName = app.node.tryGetContext('ecrRepositoryName') || 'my-app';
const environment = app.node.tryGetContext('environment') || 'production';

new EcsEcrStack(app, 'EcsEcrStack', {
  env: {
    region: awsRegion,
  },
  ecrRepositoryName,
  environment,
});