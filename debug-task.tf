# Debug task definition to test DNS resolution
resource "aws_ecs_task_definition" "debug" {
  family                   = "debug-dns"
  network_mode             = "awsvpc"
  requires_compatibilities = ["FARGATE"]
  cpu                      = 256
  memory                   = 512
  execution_role_arn       = aws_iam_role.ecs_task_execution_role.arn
  task_role_arn           = aws_iam_role.ecs_task_role.arn

  container_definitions = jsonencode([
    {
      name  = "debug-container"
      image = "busybox:latest"
      
      essential = true
      
      command = [
        "sh", "-c", 
        "echo 'Testing DNS resolution:' && nslookup dkr.ecr.${var.aws_region}.amazonaws.com && echo 'Testing ECR API:' && nslookup api.ecr.${var.aws_region}.amazonaws.com && echo 'Testing connectivity to VPC endpoints:' && nc -zv 10.0.10.5 443 && nc -zv 10.0.11.92 443 && sleep 300"
      ]
      
      logConfiguration = {
        logDriver = "awslogs"
        options = {
          "awslogs-group"         = "/ecs/debug-dns"
          "awslogs-region"        = var.aws_region
          "awslogs-stream-prefix" = "ecs"
        }
      }
    }
  ])
}

# CloudWatch Log Group for debug task
resource "aws_cloudwatch_log_group" "debug_logs" {
  name              = "/ecs/debug-dns"
  retention_in_days = 1
}