'use strict';

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface) {
    if (process.env.NODE_ENV === 'production') {
      throw new Error('Refusing to run development seeders in production');
    }

    const { sequelize } = queryInterface;

    const [airlines] = await sequelize.query(`SELECT id, code_iata FROM airlines WHERE code_iata IN ('VN', 'VJ', 'QH');`);
    const airlineMap = Object.fromEntries(airlines.map((a) => [a.code_iata, a.id]));

    if (!airlineMap.VN || !airlineMap.VJ || !airlineMap.QH) {
      throw new Error('Missing seeded airlines (VN, VJ, QH). Run 0001-seed-airlines-airports first.');
    }

    const aircraftTemplates = [
      {
        airline_id: airlineMap.VN,
        model_name: 'Airbus A321',
        // BUSINESS: 4 rows * 4 cols = 16; ECONOMY: 28 rows * 6 cols = 168 => Total = 184
        seat_capacity: 184,
        seat_map_config: JSON.stringify({
          aircraftType: 'A321',
          cabins: [
            {
              cabinClass: 'BUSINESS',
              rows: [1, 4],
              columns: ['A', 'C', 'D', 'F'],
              aislesAfter: ['C'],
            },
            {
              cabinClass: 'ECONOMY',
              rows: [10, 37],
              columns: ['A', 'B', 'C', 'D', 'E', 'F'],
              aislesAfter: ['C'],
            },
          ],
          exitRows: [15, 26],
          extraLegroomRows: [10, 15, 26],
          frontRows: [11, 12, 13],
        }),
      },
      {
        airline_id: airlineMap.VJ,
        model_name: 'Airbus A320',
        // BUSINESS (SkyBoss): 2 rows * 4 cols = 8; ECONOMY: 29 rows * 6 cols = 174 => Total = 182
        seat_capacity: 182,
        seat_map_config: JSON.stringify({
          aircraftType: 'A320',
          cabins: [
            {
              cabinClass: 'BUSINESS',
              rows: [1, 2],
              columns: ['A', 'C', 'D', 'F'],
              aislesAfter: ['C'],
            },
            {
              cabinClass: 'ECONOMY',
              rows: [10, 38],
              columns: ['A', 'B', 'C', 'D', 'E', 'F'],
              aislesAfter: ['C'],
            },
          ],
          exitRows: [15, 25],
          extraLegroomRows: [10, 15, 25],
          frontRows: [11, 12, 13],
        }),
      },
      {
        airline_id: airlineMap.QH,
        model_name: 'Boeing 787-9 Dreamliner',
        // BUSINESS: 6 rows * 4 cols = 24; ECONOMY: 30 rows * 9 cols = 270 => Total = 294
        seat_capacity: 294,
        seat_map_config: JSON.stringify({
          aircraftType: 'B787',
          cabins: [
            {
              cabinClass: 'BUSINESS',
              rows: [1, 6],
              columns: ['A', 'D', 'G', 'K'],
              aislesAfter: ['A', 'G'],
            },
            {
              cabinClass: 'ECONOMY',
              rows: [15, 44],
              columns: ['A', 'B', 'C', 'D', 'E', 'G', 'H', 'J', 'K'],
              aislesAfter: ['C', 'G'],
            },
          ],
          exitRows: [25, 36],
          extraLegroomRows: [15, 25, 36],
          frontRows: [16, 17, 18],
        }),
      },
    ];

    for (const ac of aircraftTemplates) {
      const [existing] = await sequelize.query(
        `SELECT id FROM aircrafts WHERE airline_id = :airline_id AND model_name = :model_name LIMIT 1;`,
        { replacements: { airline_id: ac.airline_id, model_name: ac.model_name } },
      );

      if (existing.length > 0) {
        await sequelize.query(
          `UPDATE aircrafts SET seat_capacity = :seat_capacity, seat_map_config = :seat_map_config WHERE id = :id;`,
          { replacements: { ...ac, id: existing[0].id } },
        );
      } else {
        await sequelize.query(
          `INSERT INTO aircrafts (airline_id, model_name, seat_capacity, seat_map_config) VALUES (:airline_id, :model_name, :seat_capacity, :seat_map_config);`,
          { replacements: ac },
        );
      }
    }
  },

  async down(queryInterface) {
    const { sequelize } = queryInterface;
    await sequelize.query(`DELETE FROM aircrafts WHERE model_name IN ('Airbus A321', 'Airbus A320', 'Boeing 787-9 Dreamliner');`);
  },
};
