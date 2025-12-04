terraform {
  required_providers {
    docker = {
      source  = "kreuzwerker/docker"
      version = "~> 3.0.1"
    }
  }
}

provider "docker" {}

resource "docker_network" "app_network" {
  name = "app_network"
}

resource "docker_volume" "pgdata" {
  name = "pgdata"
}

resource "docker_volume" "grafana_data" {
  name = "grafana_data"
}

resource "docker_image" "postgres" {
  name = "postgres:15"
}

resource "docker_container" "db" {
  name  = "db"
  image = docker_image.postgres.image_id
  restart = "unless-stopped"
  
  env = [
    "POSTGRES_USER=myuser",
    "POSTGRES_PASSWORD=mypassword",
    "POSTGRES_DB=usersdb"
  ]
  
  ports {
    internal = 5432
    external = 5432
  }
  
  volumes {
    volume_name    = docker_volume.pgdata.name
    container_path = "/var/lib/postgresql/data"
  }
  
  # Note: Mounting local file requires absolute path or careful handling in Terraform.
  # For simplicity, we skip init.sql mount in this basic TF example or assume it's handled.
  
  networks_advanced {
    name = docker_network.app_network.name
  }
}

resource "docker_image" "redis" {
  name = "redis:alpine"
}

resource "docker_container" "redis" {
  name  = "redis"
  image = docker_image.redis.image_id
  restart = "unless-stopped"
  
  ports {
    internal = 6379
    external = 6379
  }
  
  networks_advanced {
    name = docker_network.app_network.name
  }
}

# Building images with Terraform is possible but complex. 
# We assume images are built locally or pulled. 
# For this example, we'll assume local build or use a placeholder.
# In a real scenario, we'd use `docker_image` with `build` block.

resource "docker_image" "users_service" {
  name = "users-service:latest"
  build {
    context = "${path.cwd}/../users-service"
  }
}

resource "docker_container" "users_service" {
  count = 3
  name  = "users-service-${count.index}"
  image = docker_image.users_service.image_id
  restart = "unless-stopped"
  
  env = [
    "POSTGRES_HOST=db",
    "POSTGRES_USER=app_user",
    "POSTGRES_PASSWORD=securepass",
    "POSTGRES_DB=usersdb",
    "POSTGRES_PORT=5432",
    "PORT=3000",
    "REDIS_HOST=redis"
  ]
  
  ports {
    internal = 3000
    external = 3000 + count.index
  }
  
  networks_advanced {
    name = docker_network.app_network.name
  }
}

resource "docker_image" "products_service" {
  name = "products-service:latest"
  build {
    context = "${path.cwd}/../products-service"
  }
}

resource "docker_container" "products_service" {
  name  = "products-service"
  image = docker_image.products_service.image_id
  restart = "unless-stopped"
  
  env = [
    "POSTGRES_HOST=db",
    "POSTGRES_USER=app_user",
    "POSTGRES_PASSWORD=securepass",
    "POSTGRES_DB=usersdb",
    "POSTGRES_PORT=5432"
  ]
  
  ports {
    internal = 4000
    external = 4000
  }
  
  networks_advanced {
    name = docker_network.app_network.name
  }
}

resource "docker_image" "nginx" {
  name = "nginx:latest"
}

resource "docker_container" "nginx" {
  name  = "nginx"
  image = docker_image.nginx.image_id
  
  ports {
    internal = 80
    external = 8080
  }
  
  volumes {
    host_path      = abspath("${path.cwd}/../gateway/nginx.conf")
    container_path = "/etc/nginx/nginx.conf"
    read_only      = true
  }
  
  networks_advanced {
    name = docker_network.app_network.name
  }
  
  depends_on = [
    docker_container.users_service,
    docker_container.products_service
  ]
}
