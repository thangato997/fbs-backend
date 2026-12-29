# FBS-WEB Backend (`fbs-backend`)

Hệ thống API Backend (Node.js 26 LTS + Express.js TypeScript + Sequelize + MySQL 8.0 + Redis 7) cho website đặt vé máy bay **Flight Booking System (FBS-WEB)**.

- **Tài liệu thiết kế & OpenAPI:** Submodule [`docs/`](./docs) (`thangato997/fbs-docs`)
- **Frontend Repository:** [`thangato997/fbs-frontend`](https://github.com/thangato997/fbs-frontend)
- **Bảng công việc:** [GitHub Project #1](https://github.com/users/thangato997/projects/1)
- **Quy ước nhóm:** Xem [`CONTRIBUTING.md`](./CONTRIBUTING.md) và `AGENTS.md`

## Yêu cầu môi trường
- **Node.js 26 LTS** (`.nvmrc = 26`)
- **Docker Desktop** (chạy MySQL 8.0, Redis 7, Mailpit qua `docker-compose.yml`)

## Khởi chạy nhanh

### 1. Dev backend cục bộ (chỉ chạy hạ tầng MySQL, Redis, Mailpit)
```bash
git clone --recurse-submodules https://github.com/thangato997/fbs-backend.git
cd fbs-backend
cp .env.example .env
docker compose up -d mysql redis mailpit
npm install
npm run db:migrate
npm run db:seed
npm run dev
```

### 2. Chạy full-stack 5 container bằng Docker Compose (`DEP-01`)
Yêu cầu repo `fbs-frontend` nằm cạnh `fbs-backend` (hoặc cấu hình `FRONTEND_CONTEXT` trong `.env`):
```bash
cp .env.example .env
docker compose up --build
```
- **Frontend (Nginx):** `http://localhost`
- **Backend Swagger UI:** `http://localhost:8080/api-docs`
- **Mailpit Web UI:** `http://localhost:8025`

## Các lệnh kiểm tra chuẩn (Chạy trước khi mở PR)
```bash
npm run lint
npm run typecheck
npm test
npm run build
```
