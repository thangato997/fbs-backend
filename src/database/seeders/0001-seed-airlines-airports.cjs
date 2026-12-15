'use strict';

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface) {
    if (process.env.NODE_ENV === 'production') {
      throw new Error('Refusing to run development seeders in production');
    }

    const { sequelize } = queryInterface;

    const airlines = [
      {
        code_iata: 'VN',
        name: 'Vietnam Airlines',
        logo_url: 'https://cdn.sanve.vn/airlines/vn.png',
        is_active: true,
      },
      {
        code_iata: 'VJ',
        name: 'Vietjet Air',
        logo_url: 'https://cdn.sanve.vn/airlines/vj.png',
        is_active: true,
      },
      {
        code_iata: 'QH',
        name: 'Bamboo Airways',
        logo_url: 'https://cdn.sanve.vn/airlines/qh.png',
        is_active: true,
      },
    ];

    for (const airline of airlines) {
      await sequelize.query(
        `
        INSERT INTO airlines (code_iata, name, logo_url, is_active)
        VALUES (:code_iata, :name, :logo_url, :is_active) AS incoming
        ON DUPLICATE KEY UPDATE
          name = incoming.name,
          logo_url = incoming.logo_url,
          is_active = incoming.is_active;
        `,
        { replacements: airline },
      );
    }

    const airports = [
      // 10 sân bay nội địa Việt Nam
      { code_iata: 'SGN', city_name: 'Hồ Chí Minh', airport_name: 'Cảng hàng không quốc tế Tân Sơn Nhất', country_code: 'VN', timezone: 'Asia/Ho_Chi_Minh' },
      { code_iata: 'HAN', city_name: 'Hà Nội', airport_name: 'Cảng hàng không quốc tế Nội Bài', country_code: 'VN', timezone: 'Asia/Ho_Chi_Minh' },
      { code_iata: 'DAD', city_name: 'Đà Nẵng', airport_name: 'Cảng hàng không quốc tế Đà Nẵng', country_code: 'VN', timezone: 'Asia/Ho_Chi_Minh' },
      { code_iata: 'CXR', city_name: 'Nha Trang', airport_name: 'Cảng hàng không quốc tế Cam Ranh', country_code: 'VN', timezone: 'Asia/Ho_Chi_Minh' },
      { code_iata: 'PQC', city_name: 'Phú Quốc', airport_name: 'Cảng hàng không quốc tế Phú Quốc', country_code: 'VN', timezone: 'Asia/Ho_Chi_Minh' },
      { code_iata: 'HPH', city_name: 'Hải Phòng', airport_name: 'Cảng hàng không quốc tế Cát Bi', country_code: 'VN', timezone: 'Asia/Ho_Chi_Minh' },
      { code_iata: 'VCA', city_name: 'Cần Thơ', airport_name: 'Cảng hàng không quốc tế Cần Thơ', country_code: 'VN', timezone: 'Asia/Ho_Chi_Minh' },
      { code_iata: 'HUI', city_name: 'Huế', airport_name: 'Cảng hàng không quốc tế Phú Bài', country_code: 'VN', timezone: 'Asia/Ho_Chi_Minh' },
      { code_iata: 'DLI', city_name: 'Đà Lạt', airport_name: 'Cảng hàng không quốc tế Liên Khương', country_code: 'VN', timezone: 'Asia/Ho_Chi_Minh' },
      { code_iata: 'VII', city_name: 'Vinh', airport_name: 'Cảng hàng không quốc tế Vinh', country_code: 'VN', timezone: 'Asia/Ho_Chi_Minh' },
      // 2 sân bay quốc tế
      { code_iata: 'SIN', city_name: 'Singapore', airport_name: 'Singapore Changi Airport', country_code: 'SG', timezone: 'Asia/Singapore' },
      { code_iata: 'BKK', city_name: 'Bangkok', airport_name: 'Suvarnabhumi Airport', country_code: 'TH', timezone: 'Asia/Bangkok' },
    ];

    for (const airport of airports) {
      await sequelize.query(
        `
        INSERT INTO airports (code_iata, city_name, airport_name, country_code, timezone)
        VALUES (:code_iata, :city_name, :airport_name, :country_code, :timezone) AS incoming
        ON DUPLICATE KEY UPDATE
          city_name = incoming.city_name,
          airport_name = incoming.airport_name,
          country_code = incoming.country_code,
          timezone = incoming.timezone;
        `,
        { replacements: airport },
      );
    }
  },

  async down(queryInterface) {
    const { sequelize } = queryInterface;
    await sequelize.query(`DELETE FROM airports WHERE code_iata IN ('SGN','HAN','DAD','CXR','PQC','HPH','VCA','HUI','DLI','VII','SIN','BKK');`);
    await sequelize.query(`DELETE FROM airlines WHERE code_iata IN ('VN','VJ','QH');`);
  },
};
