'use strict';

const bcrypt = require('bcryptjs');

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface) {
    if (process.env.NODE_ENV === 'production') {
      throw new Error('Refusing to run development seeders in production');
    }

    const { sequelize } = queryInterface;

    const passwordHash = await bcrypt.hash('SanVe@2026', 10);

    const users = [
      {
        email: 'member@sanve.vn',
        phone: '0901000001',
        password_hash: passwordHash,
        full_name: 'Nguyễn Văn Thành Viên',
        role: 'MEMBER',
        status: 'ACTIVE',
        loyalty_points: 1500,
      },
      {
        email: 'cs.staff@sanve.vn',
        phone: '0901000002',
        password_hash: passwordHash,
        full_name: 'Trần Thị Chăm Sóc',
        role: 'CS_STAFF',
        status: 'ACTIVE',
        loyalty_points: 0,
      },
      {
        email: 'ops.admin@sanve.vn',
        phone: '0901000003',
        password_hash: passwordHash,
        full_name: 'Lê Hoàng Vận Hành',
        role: 'OPS_ADMIN',
        status: 'ACTIVE',
        loyalty_points: 0,
      },
      {
        email: 'super.admin@sanve.vn',
        phone: '0901000004',
        password_hash: passwordHash,
        full_name: 'Phạm Quản Trị Hệ Thống',
        role: 'SUPER_ADMIN',
        status: 'ACTIVE',
        loyalty_points: 0,
      },
    ];

    for (const user of users) {
      await sequelize.query(
        `
        INSERT INTO users (email, phone, password_hash, full_name, role, status, loyalty_points)
        VALUES (:email, :phone, :password_hash, :full_name, :role, :status, :loyalty_points) AS incoming
        ON DUPLICATE KEY UPDATE
          full_name = incoming.full_name,
          role = incoming.role,
          status = incoming.status;
        `,
        { replacements: user },
      );
    }

    const now = new Date();
    const startDate = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    const endDate = new Date(now.getTime() + 180 * 24 * 60 * 60 * 1000);

    const promotions = [
      {
        code: 'SANVE300',
        discount_type: 'FIXED',
        discount_value: '300000.00',
        min_order_value: '1500000.00',
        max_discount: '300000.00',
        usage_limit: 500,
        used_count: 0,
        start_date: startDate,
        end_date: endDate,
        is_active: true,
      },
      {
        code: 'TET2026',
        discount_type: 'PERCENT',
        discount_value: '15.00',
        min_order_value: '2000000.00',
        max_discount: '500000.00',
        usage_limit: 1000,
        used_count: 0,
        start_date: startDate,
        end_date: endDate,
        is_active: true,
      },
    ];

    for (const promo of promotions) {
      await sequelize.query(
        `
        INSERT INTO promotions (
          code, discount_type, discount_value, min_order_value, max_discount,
          usage_limit, used_count, start_date, end_date, is_active
        )
        VALUES (
          :code, :discount_type, :discount_value, :min_order_value, :max_discount,
          :usage_limit, :used_count, :start_date, :end_date, :is_active
        ) AS incoming
        ON DUPLICATE KEY UPDATE
          discount_type = incoming.discount_type,
          discount_value = incoming.discount_value,
          min_order_value = incoming.min_order_value,
          max_discount = incoming.max_discount,
          usage_limit = incoming.usage_limit,
          start_date = incoming.start_date,
          end_date = incoming.end_date,
          is_active = incoming.is_active;
        `,
        { replacements: promo },
      );
    }
  },

  async down(queryInterface) {
    const { sequelize } = queryInterface;
    await sequelize.query(`DELETE FROM promotions WHERE code IN ('SANVE300', 'TET2026');`);
    await sequelize.query(`DELETE FROM users WHERE email IN ('member@sanve.vn', 'cs.staff@sanve.vn', 'ops.admin@sanve.vn', 'super.admin@sanve.vn');`);
  },
};
