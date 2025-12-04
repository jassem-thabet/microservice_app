FROM node:18-alpine

WORKDIR /usr/src/app

# Copier package.json en premier pour tirer parti du cache Docker
COPY package.json package-lock.json* ./

RUN npm install --production

COPY . .

EXPOSE 3000

CMD ["node", "app.js"]
