# Hướng dẫn Phối hợp Nhóm – Dự án FBS-WEB (`fbs-frontend` & `fbs-backend`)

Tài liệu này là **quy ước làm việc chung cho 3 thành viên** (`TV1`, `TV2`, `TV3`) để mọi người làm song song trên GitHub Project #1 mà không giẫm chân nhau, không lệch API và không tốn thời gian sửa Git conflict.

---

## 1. Phân vai & 1 Bảng việc duy nhất
- **GitHub Project #1:** [Flight Booking System Board](https://github.com/users/thangato997/projects/1)
  - `TV1` (`duyhdo`) · `TV2` (`trungdungnguyen2012-arch`) · `TV3` (`thangato997`)
- **Luồng trạng thái thẻ:** `Todo` ➔ `In Progress` (khi tạo nhánh) ➔ `Review` (khi mở PR) ➔ `Testing` (nếu cần test tay) ➔ `Done` (sau khi merge).
- **Quy tắc:** Mỗi người chỉ kéo tối đa **1–2 thẻ** sang `In Progress` cùng lúc. Không tự ý code tính năng chưa có ticket hoặc tự ý đổi tên trường JSON khác với `docs/openapi.yaml`.

---

## 2. Lệnh Git chuẩn hàng ngày (Tránh lỗi mất `docs/` & Conflict)

### Lần đầu clone repo về máy
```bash
git clone --recurse-submodules https://github.com/thangato997/fbs-frontend.git
git clone --recurse-submodules https://github.com/thangato997/fbs-backend.git
```
*(Nếu đã clone trước đó mà thư mục `docs/` bị trống, chạy: `git submodule update --init --recursive`)*

### Trước khi bắt đầu mỗi ticket mới
```bash
git switch master
git pull --recurse-submodules origin master
git switch -c feat/FE-06-home-search
```
- **Quy ước đặt tên nhánh:** `<type>/<TICKET-ID>-<mo-ta-ngan>`
  - `feat/FE-06-home-search`, `feat/BE-04-auth-jwt`, `fix/BE-07-cutoff-time`, `chore/FE-02-design-tokens`
- **Quy ước commit:** `<type>(<scope>): <mô tả ngắn> (<TICKET-ID>)`
  - Ví dụ: `feat(flight): implement airport autocomplete api (BE-06)`

---

## 3. Thứ tự mở khóa Sprint 0 (1–2 ngày đầu)
Để không ai tự cài `package.json` xung đột với người khác, cả nhóm đi đúng 2 nhịp sau trước khi tách sang Sprint 1:
1. **Nhịp 1:** `TV1` làm **`FE-01`** (Skeleton React/Vite) · `TV3` làm **`BE-01`** (Skeleton Express/TS) · `TV2` review PR chuẩn hóa, chạy thử Docker (`mysql`, `redis`, `mailpit`) và chuẩn bị token Figma.
2. **Nhịp 2 (sau khi `FE-01` & `BE-01` đã merge vào `master`):**
   - `TV1` làm **`BE-02`** (17 bảng DB Migrations & Models)
   - `TV2` làm **`FE-02`** (Design Tokens) ➔ **`BE-03`** (Seed Data) & **`FE-04`** (Component Library)
   - `TV3` làm **`FE-03`** (`openapi-typescript` + `openapi-fetch` + MSW) ➔ **`FE-10`**

---

## 4. Làm việc song song không chờ nhau (Contract-First + MSW)
- **Backend (`BE-*`):** Code đúng schema, status code và 18 `error.code` trong `docs/openapi.yaml`. Nếu phát hiện thiếu field, mở PR sửa `fbs-docs` trước rồi báo cả nhóm cập nhật `docs/`.
- **Frontend (`FE-*`):** Sinh type từ `docs/openapi.yaml` bằng `npm run api:generate`, code UI ngay trên dữ liệu giả lập **MSW** (`src/mocks/handlers/<nhom>.handlers.ts`).
- **Tích hợp (`INT-*`):** Chỉ tắt MSW cho đúng nhóm API đã xong Backend qua biến `VITE_MOCK_DISABLED_GROUPS` (ví dụ `auth_core`), giữ nguyên MSW cho các nhóm chưa làm tới.
- **Chống conflict file chung:**
  - Tách file dịch i18n theo module (`src/i18n/locales/{vi,en}/{common,auth,flight,booking,mmb,member,admin}.json`).
  - Tách router và MSW handlers theo từng module, tránh dồn tất cả vào 1 file duy nhất.

---

## 5. Quy tắc Pull Request & Review chéo
- **1 PR = 1 Ticket**, kích thước gọn (`< 400` dòng code mới nếu có thể), luôn ghi `Closes #<issue_number>` trong PR description.
- **Vòng xoay Review chéo (SLA ≤ 24h):**
  - `TV1` mở PR ➔ `TV2` review
  - `TV2` mở PR ➔ `TV3` review
  - `TV3` mở PR ➔ `TV1` review
- Trước khi mở PR, chạy đủ bộ kiểm tra local:
  ```bash
  npm run lint && npm run typecheck && npm test && npm run build
  ```
- Dùng **Squash and merge** khi hợp nhất vào `master` (đảm bảo CI xanh và có 1 approve).

---

## 6. Nhịp trao đổi trên Zalo (Nhẹ nhàng, không họp dài)
- **2 buổi call nhanh 15 phút/tuần** (gợi ý: tối Thứ 2 chốt việc tuần, tối Thứ 6 ghép nhánh chạy thử Docker).
- **Check-in ngắn trên nhóm Zalo** khi xong việc hoặc khi cần review (copy mẫu 3 dòng):
  ```text
  [Update - TV1]
  - Đã xong: BE-06 (mở PR #xx, nhờ @TV2 review giúp)
  - Đang làm: BE-07 (còn phần lọc giờ bay)
  - Cần hỗ trợ: Không / Cần chốt lại field X trong openapi.yaml
  ```
- **Quy tắc 2 tiếng:** Nếu bị kẹt một lỗi hoặc không rõ nghiệp vụ quá **2 tiếng**, nhắn ngay lên nhóm Zalo kèm ảnh/log để mọi người gỡ cùng, không tự đoán ý rồi code lệch thiết kế.
