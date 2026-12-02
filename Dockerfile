# docker build -t orderflow .   (run from this folder)
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json* .npmrc ./
RUN npm ci || npm install
COPY . .
RUN npx prisma generate && npm run build

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/prisma ./prisma
COPY --from=build /app/public ./public
COPY --from=build /app/package.json ./package.json
EXPOSE 4200
# Apply migrations, then start API + relay + consumers in one process.
CMD ["sh", "-c", "npx prisma migrate deploy && node dist/src/main.js"]
