'use strict';

function toUtcSqlDateTime(date) {
  return date.toISOString().slice(0, 23).replace('T', ' ');
}

function buildSeatLayoutFromConfig(rawConfig) {
  const config = typeof rawConfig === 'string' ? JSON.parse(rawConfig) : rawConfig;
  const exitSet = new Set(config.exitRows || []);
  const extraLegroomSet = new Set(config.extraLegroomRows || []);
  const frontSet = new Set(config.frontRows || []);

  const seats = [];
  let businessCount = 0;
  let economyCount = 0;

  for (const cabin of config.cabins || []) {
    const [startRow, endRow] = cabin.rows;
    for (let row = startRow; row <= endRow; row++) {
      for (const col of cabin.columns) {
        let seatType = 'STANDARD';
        let extraFee = '0.00';

        if (cabin.cabinClass === 'BUSINESS') {
          seatType = 'FRONT';
          extraFee = '0.00';
          businessCount++;
        } else {
          economyCount++;
          if (exitSet.has(row)) {
            seatType = 'EXIT_ROW';
            extraFee = '150000.00';
          } else if (extraLegroomSet.has(row)) {
            seatType = 'EXTRA_LEGROOM';
            extraFee = '120000.00';
          } else if (frontSet.has(row)) {
            seatType = 'FRONT';
            extraFee = '80000.00';
          }
        }

        seats.push({
          seat_number: `${row}${col}`,
          cabin_class: cabin.cabinClass,
          seat_type: seatType,
          extra_fee: extraFee,
        });
      }
    }
  }

  return { seats, businessCount, economyCount };
}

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

    const [airports] = await sequelize.query(`SELECT id, code_iata FROM airports WHERE code_iata IN ('SGN', 'HAN', 'DAD');`);
    const airportMap = Object.fromEntries(airports.map((a) => [a.code_iata, a.id]));

    if (!airportMap.SGN || !airportMap.HAN || !airportMap.DAD) {
      throw new Error('Missing seeded airports (SGN, HAN, DAD). Run 0001-seed-airlines-airports first.');
    }

    const [aircrafts] = await sequelize.query(`SELECT id, airline_id, seat_map_config FROM aircrafts;`);
    const aircraftByAirline = new Map();
    const layoutByAircraftId = new Map();

    for (const ac of aircrafts) {
      aircraftByAirline.set(ac.airline_id, ac.id);
      layoutByAircraftId.set(ac.id, buildSeatLayoutFromConfig(ac.seat_map_config));
    }

    for (const code of ['VN', 'VJ', 'QH']) {
      const aId = airlineMap[code];
      if (!aircraftByAirline.has(aId)) {
        throw new Error(`Missing seeded aircraft for airline ${code}. Run 0002-seed-aircrafts first.`);
      }
    }

    // 6 tuyến bay (3 cặp khứ hồi)
    const routes = [
      { dep: 'SGN', arr: 'HAN', durationMin: 130, basePrice: 1450000, codePrefix: '1' },
      { dep: 'HAN', arr: 'SGN', durationMin: 130, basePrice: 1450000, codePrefix: '2' },
      { dep: 'SGN', arr: 'DAD', durationMin: 80, basePrice: 950000, codePrefix: '3' },
      { dep: 'DAD', arr: 'SGN', durationMin: 80, basePrice: 950000, codePrefix: '4' },
      { dep: 'HAN', arr: 'DAD', durationMin: 80, basePrice: 980000, codePrefix: '5' },
      { dep: 'DAD', arr: 'HAN', durationMin: 80, basePrice: 980000, codePrefix: '6' },
    ];

    // 6 khung giờ/ngày phủ đủ cả 3 hãng (VN, VJ, QH) - giờ UTC (00:00 UTC = 07:00 VN)
    const dailySlots = [
      { airline: 'VN', hourUtc: 0, minUtc: 0, slotIdx: 1, priceFactor: 1.15 },  // 07:00 VN
      { airline: 'VJ', hourUtc: 1, minUtc: 30, slotIdx: 2, priceFactor: 0.90 }, // 08:30 VN
      { airline: 'QH', hourUtc: 3, minUtc: 15, slotIdx: 3, priceFactor: 1.00 }, // 10:15 VN
      { airline: 'VN', hourUtc: 7, minUtc: 0, slotIdx: 4, priceFactor: 1.20 },  // 14:00 VN
      { airline: 'VJ', hourUtc: 10, minUtc: 30, slotIdx: 5, priceFactor: 0.95 }, // 17:30 VN
      { airline: 'QH', hourUtc: 13, minUtc: 0, slotIdx: 6, priceFactor: 1.05 }, // 20:00 VN
    ];

    const now = new Date();
    const startDayUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 0, 0);

    // Kiểm tra các chuyến đã tồn tại để đảm bảo chạy lại lần 2 không trùng lặp
    const [existingRows] = await sequelize.query(
      `SELECT flight_number, departure_time FROM flights WHERE departure_time >= :startDate;`,
      { replacements: { startDate: toUtcSqlDateTime(new Date(startDayUtc)) } },
    );
    const existingKeys = new Set(
      existingRows.map((r) => `${r.flight_number}_${new Date(r.departure_time).toISOString()}`),
    );

    const flightsToInsert = [];

    for (let dayOffset = 0; dayOffset <= 60; dayOffset++) {
      for (const route of routes) {
        for (const slot of dailySlots) {
          const airlineId = airlineMap[slot.airline];
          const aircraftId = aircraftByAirline.get(airlineId);
          const depAirportId = airportMap[route.dep];
          const arrAirportId = airportMap[route.arr];

          const depDate = new Date(startDayUtc + dayOffset * 86400000);
          depDate.setUTCHours(slot.hourUtc, slot.minUtc, 0, 0);
          const arrDate = new Date(depDate.getTime() + route.durationMin * 60000);

          const flightNumber = `${slot.airline}${route.codePrefix}${String(slot.slotIdx).padStart(2, '0')}`;
          const uniqueKey = `${flightNumber}_${depDate.toISOString()}`;

          if (existingKeys.has(uniqueKey)) {
            continue;
          }

          flightsToInsert.push({
            flight_number: flightNumber,
            airline_id: airlineId,
            aircraft_id: aircraftId,
            departure_airport_id: depAirportId,
            arrival_airport_id: arrAirportId,
            departure_terminal: 'T1',
            arrival_terminal: 'T1',
            departure_time: depDate,
            arrival_time: arrDate,
            // Các slot đều 00:00–13:00 UTC nên ngày UTC trùng ngày giờ địa phương (+07/+08).
            service_date: depDate.toISOString().slice(0, 10),
            schedule_pattern: 'Chuyến lẻ',
            status: 'ON_TIME',
            delay_minutes: 0,
            _baseFare: Math.round((route.basePrice * slot.priceFactor) / 10000) * 10000,
          });
        }
      }
    }

    if (flightsToInsert.length === 0) {
      return;
    }

    // Sắp xếp tăng dần theo departure_time để minDep và maxDep của từng batch luôn bao phủ 100% chuyến trong batch
    flightsToInsert.sort((a, b) => a.departure_time.getTime() - b.departure_time.getTime());

    // 180 = 5 ngày * 36 chuyến/ngày (bội số chẵn của 36)
    const BATCH_SIZE = 180;
    for (let i = 0; i < flightsToInsert.length; i += BATCH_SIZE) {
      const batch = flightsToInsert.slice(i, i + BATCH_SIZE);

      await sequelize.transaction(async (transaction) => {
        const flightRecords = batch.map(({ _baseFare, ...rest }) => rest);
        await queryInterface.bulkInsert('flights', flightRecords, { transaction });

        const minDep = toUtcSqlDateTime(batch[0].departure_time);
        const maxDep = toUtcSqlDateTime(batch[batch.length - 1].departure_time);
        const [insertedFlights] = await sequelize.query(
          `SELECT id, flight_number, departure_time FROM flights WHERE departure_time BETWEEN :minDep AND :maxDep;`,
          { replacements: { minDep, maxDep }, transaction },
        );

        const idMap = new Map(
          insertedFlights.map((f) => [`${f.flight_number}_${new Date(f.departure_time).toISOString()}`, f.id]),
        );

        const fareClassesBatch = [];
        const seatsBatch = [];

        for (const item of batch) {
          const flightId = idMap.get(`${item.flight_number}_${item.departure_time.toISOString()}`);
          if (!flightId) {
            throw new Error(
              `Failed to resolve inserted flight ID for ${item.flight_number} at ${item.departure_time.toISOString()}`,
            );
          }

          const layout = layoutByAircraftId.get(item.aircraft_id);
          const ecoTotal = layout.economyCount;
          const bizTotal = layout.businessCount;

          // Chia tỷ lệ sức chứa Economy khớp đúng số ghế Economy thực tế của tàu bay
          const ecoLiteCap = Math.floor(ecoTotal * 0.35);
          const ecoStandardCap = Math.floor(ecoTotal * 0.45);
          const ecoFlexCap = ecoTotal - ecoLiteCap - ecoStandardCap;

          const base = item._baseFare;

          fareClassesBatch.push(
            {
              flight_id: flightId,
              cabin_class: 'ECONOMY',
              class_code: 'ECO_LITE',
              fare_family_name: 'Eco Lite',
              is_popular: false,
              base_fare: base.toFixed(2),
              tax_amount: '150000.00',
              surcharge: '200000.00',
              carry_on_kg: 7,
              checked_baggage_kg: 0,
              seat_selection_free: false,
              refundable: false,
              exchangeable: true,
              refund_fee: '0.00',
              exchange_fee: '450000.00',
              seats_capacity: ecoLiteCap,
              seats_available: ecoLiteCap,
              version: 0,
            },
            {
              flight_id: flightId,
              cabin_class: 'ECONOMY',
              class_code: 'ECO_STANDARD',
              fare_family_name: 'Eco Standard',
              is_popular: true,
              base_fare: (base + 300000).toFixed(2),
              tax_amount: '150000.00',
              surcharge: '200000.00',
              carry_on_kg: 7,
              checked_baggage_kg: 20,
              seat_selection_free: false,
              refundable: false,
              exchangeable: true,
              refund_fee: '0.00',
              exchange_fee: '350000.00',
              seats_capacity: ecoStandardCap,
              seats_available: ecoStandardCap,
              version: 0,
            },
            {
              flight_id: flightId,
              cabin_class: 'ECONOMY',
              class_code: 'ECO_FLEX',
              fare_family_name: 'Eco Flex',
              is_popular: false,
              base_fare: (base + 750000).toFixed(2),
              tax_amount: '150000.00',
              surcharge: '200000.00',
              carry_on_kg: 10,
              checked_baggage_kg: 30,
              seat_selection_free: true,
              refundable: true,
              exchangeable: true,
              refund_fee: '300000.00',
              exchange_fee: '0.00',
              seats_capacity: ecoFlexCap,
              seats_available: ecoFlexCap,
              version: 0,
            },
            {
              flight_id: flightId,
              cabin_class: 'BUSINESS',
              class_code: 'BUSINESS',
              fare_family_name: 'Business Class',
              is_popular: false,
              base_fare: (base * 2.4).toFixed(2),
              tax_amount: '250000.00',
              surcharge: '300000.00',
              carry_on_kg: 14,
              checked_baggage_kg: 40,
              seat_selection_free: true,
              refundable: true,
              exchangeable: true,
              refund_fee: '200000.00',
              exchange_fee: '0.00',
              seats_capacity: bizTotal,
              seats_available: bizTotal,
              version: 0,
            },
          );

          for (const seat of layout.seats) {
            seatsBatch.push({
              flight_id: flightId,
              seat_number: seat.seat_number,
              cabin_class: seat.cabin_class,
              seat_type: seat.seat_type,
              extra_fee: seat.extra_fee,
              status: 'AVAILABLE',
              version: 0,
            });
          }
        }

        await queryInterface.bulkInsert('flight_fare_classes', fareClassesBatch, { transaction });

        // Chia nhỏ seatsBatch thành các chunk 2000 dòng để không vượt max_allowed_packet của MySQL
        const SEAT_CHUNK_SIZE = 2000;
        for (let s = 0; s < seatsBatch.length; s += SEAT_CHUNK_SIZE) {
          await queryInterface.bulkInsert('seat_inventories', seatsBatch.slice(s, s + SEAT_CHUNK_SIZE), {
            transaction,
          });
        }
      });
    }
  },

  async down(queryInterface) {
    const { sequelize } = queryInterface;
    await sequelize.query(`
      DELETE FROM flights
      WHERE flight_number REGEXP '^(VN|VJ|QH)[1-6]0[1-6]$';
    `);
  },
};
