pipeline {
  agent any
  options { disableConcurrentBuilds() }
  environment {
    COMPOSE_PROJECT_NAME = "gorod-drive-ci-${BUILD_NUMBER}"
    APP_PORT = '18080'
    BASE_URL = 'http://127.0.0.1:18080'
  }
  stages {
    stage('Build and deploy test stand') {
      steps { sh 'docker compose build gateway && docker compose up -d --no-build --wait' }
    }
    stage('Integration tests') {
      steps { sh 'npm test' }
    }
  }
  post {
    failure { sh 'docker compose logs --no-color' }
    always { sh 'docker compose down --volumes' }
  }
}
