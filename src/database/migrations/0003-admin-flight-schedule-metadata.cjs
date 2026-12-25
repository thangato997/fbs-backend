'use strict';

function formatLocalDate(value, timeZone) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new Error(`Invalid departure_time value while backfilling service_date: ${String(value)}`);
  }

  let zone = timeZone || 'Asia/Ho_Chi_Minh';
  let parts;
  try {
    parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: zone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(date);
  } catch {
    zone = 'Asia/Ho_Chi_Minh';
    parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: zone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(date);
  }

  const read = (type) => parts.find((part) => part.type === type)?.value;
  return `${read('year')}-${read('month')}-${read('day')}`;
}

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface) {
    const { sequelize } = queryInterface;

    await sequelize.query(`
      ALTER TABLE flights
        ADD COLUMN service_date CHAR(10) NULL,
        ADD COLUMN schedule_pattern VARCHAR(40) NOT NULL DEFAULT 'Chuyến lẻ';
    `);

    // Backfill ngày khởi hành theo timezone sân bay để unique index phản ánh đúng ngày dịch vụ.
    const [rows] = await sequelize.query(`
      SELECT f.id, f.departure_time, a.timezone
      FROM flights f
      INNER JOIN airports a ON a.id = f.departure_airport_id;
    `);

    for (const row of rows) {
      const serviceDate = formatLocalDate(row.departure_time, row.timezone);
      await sequelize.query('UPDATE flights SET service_date = :serviceDate WHERE id = :id', {
        replacements: { serviceDate, id: row.id },
      });
    }

    const [duplicates] = await sequelize.query(`
      SELECT flight_number, service_date, COUNT(*) AS duplicate_count
      FROM flights
      GROUP BY flight_number, service_date
      HAVING COUNT(*) > 1
      LIMIT 10;
    `);
    if (duplicates.length > 0) {
      const sample = duplicates
        .map((row) => `${row.flight_number}/${row.service_date} x${row.duplicate_count}`)
        .join(', ');
      throw new Error(
        `Cannot add uq_flights_number_service_date: duplicate flights already exist (${sample}). ` +
          'Resolve duplicates before running this migration.',
      );
    }

    await sequelize.query(`
      ALTER TABLE flights
        MODIFY COLUMN service_date CHAR(10) NOT NULL,
        ADD CONSTRAINT uq_flights_number_service_date UNIQUE (flight_number, service_date);
    `);
  },

  async down(queryInterface) {
    const { sequelize } = queryInterface;

    await sequelize.query(`
      ALTER TABLE flights
        DROP INDEX uq_flights_number_service_date,
        DROP COLUMN schedule_pattern,
        DROP COLUMN service_date;
    `);
  },
};
