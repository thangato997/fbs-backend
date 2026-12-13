'use strict';

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface) {
    const { sequelize } = queryInterface;

    const [airlines] = await sequelize.query(`SELECT id, code_iata FROM airlines WHERE code_iata IN ('VN', 'VJ', 'QH');`);
    const airlineMap = Object.fromEntries(airlines.map((a) => [a.code_iata, a.id]));

    const [airports] = await sequelize.query(`SELECT id, code_iata FROM airports WHERE code_iata IN ('SGN', 'HAN', 'DAD');`);
    const airportMap = Object.fromEntries(airports.map((a) => [a.code_iata, a.id]));

    const [aircrafts] = await sequelize.query(`SELECT id, airline_id FROM aircrafts;`);
    const aircraftByAirline = Object.fromEntries(aircrafts.map((ac) => [ac.airline_id, ac.id]));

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

    // Tạo sẵn danh sách 36 ghế mẫu cho mỗi chuyến (6 ghế Business + 30 ghế Economy)
    const seatTemplates = [];
    for (const row of [1, 2]) {
      for (const col of ['A', 'C', 'D']) {
        seatTemplates.push({ seat_number: `${row}${col}`, cabin_class: 'BUSINESS', seat_type: 'FRONT', extra_fee: '0.00' });
      }
    }
    for (const row of [10, 11, 12, 15, 16]) {
      for (const col of ['A', 'B', 'C', 'D', 'E', 'F']) {
        const isExit = row === 15;
        const isFront = row === 10;
        seatTemplates.push({
          seat_number: `${row}${col}`,
          cabin_class: 'ECONOMY',
          seat_type: isExit ? 'EXIT_ROW' : isFront ? 'FRONT' : 'STANDARD',
          extra_fee: isExit ? '150000.00' : isFront ? '80000.00' : '0.00',
        });
      }
    }

    const now = new Date();
    const startDayUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 0, 0, 0);

    // Kiểm tra các chuyến đã tồn tại để đảm bảo chạy lại lần 2 không trùng lặp
    const [existingRows] = await sequelize.query(
      `SELECT flight_number, departure_time FROM flights WHERE departure_time >= :startDate;`,
      { replacements: { startDate: new Date(startDayUtc) } },
    );
    const existingKeys = new Set(
      existingRows.map((r) => `${r.flight_number}_${new Date(r.departure_time).toISOString()}`),
    );

    const flightsToInsert = [];

    for (let dayOffset = 0; dayOffset < 60; dayOffset++) {
      for (const route of routes) {
        for (const slot of dailySlots) {
          const airlineId = airlineMap[slot.airline];
          const aircraftId = aircraftByAirline[airlineId];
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
            departure_terminal: route.dep === 'SGN' ? 'T1' : 'T1',
            arrival_terminal: route.arr === 'SGN' ? 'T1' : 'T1',
            departure_time: depDate,
            arrival_time: arrDate,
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

    // Insert từng batch 200 chuyến để tối ưu tốc độ
    const BATCH_SIZE = 200;
    for (let i = 0; i < flightsToInsert.length; i += BATCH_SIZE) {
      const batch = flightsToInsert.slice(i, i + BATCH_SIZE);
      const flightRecords = batch.map(({ _baseFare, ...rest }) => rest);

      await queryInterface.bulkInsert('flights', flightRecords);

      // Lấy lại ID vừa insert theo khoảng thời gian của batch
      const minDep = batch[0].departure_time;
      const maxDep = batch[batch.length - 1].departure_time;
      const [insertedFlights] = await sequelize.query(
        `SELECT id, flight_number, departure_time FROM flights WHERE departure_time BETWEEN :minDep AND :maxDep;`,
        { replacements: { minDep, maxDep } },
      );

      const idMap = new Map(
        insertedFlights.map((f) => [`${f.flight_number}_${new Date(f.departure_time).toISOString()}`, f.id]),
      );

      const fareClassesBatch = [];
      const seatsBatch = [];

      for (const item of batch) {
        const flightId = idMap.get(`${item.flight_number}_${item.departure_time.toISOString()}`);
        if (!flightId) continue;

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
            seats_capacity: 40,
            seats_available: 40,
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
            seats_capacity: 50,
            seats_available: 50,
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
            seats_capacity: 30,
            seats_available: 30,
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
            seats_capacity: 12,
            seats_available: 12,
            version: 0,
          },
        );

        for (const seat of seatTemplates) {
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

      if (fareClassesBatch.length > 0) {
        await queryInterface.bulkInsert('flight_fare_classes', fareClassesBatch);
      }
      if (seatsBatch.length > 0) {
        await queryInterface.bulkInsert('seat_inventories', seatsBatch);
      }
    }
  },

  async down(queryInterface) {
    const { sequelize } = queryInterface;
    await sequelize.query(`DELETE FROM seat_inventories;`);
    await sequelize.query(`DELETE FROM flight_fare_classes;`);
    await sequelize.query(`DELETE FROM flights;`);
  },
};