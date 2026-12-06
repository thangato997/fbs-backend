'use strict';

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface) {
    const { sequelize } = queryInterface;

    // 1. USERS & SAVED PASSENGERS
    await sequelize.query(`
      CREATE TABLE users (
        id              BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
        email           VARCHAR(120) NOT NULL UNIQUE,
        phone           VARCHAR(20) UNIQUE,
        password_hash   VARCHAR(255) NOT NULL,
        full_name       VARCHAR(120) NOT NULL,
        role            VARCHAR(30) NOT NULL DEFAULT 'MEMBER',
        status          VARCHAR(20) NOT NULL DEFAULT 'PENDING_VERIFY',
        failed_attempts INT NOT NULL DEFAULT 0,
        locked_until    DATETIME(3) NULL,
        loyalty_points  INT NOT NULL DEFAULT 0,
        created_at      DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
        updated_at      DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
        CONSTRAINT chk_users_role CHECK (role IN ('MEMBER', 'CS_STAFF', 'OPS_ADMIN', 'SUPER_ADMIN')),
        CONSTRAINT chk_users_status CHECK (status IN ('PENDING_VERIFY', 'ACTIVE', 'LOCKED', 'DISABLED'))
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);

    await sequelize.query(`
      CREATE TABLE saved_passengers (
        id                BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
        user_id           BIGINT UNSIGNED NOT NULL,
        title             VARCHAR(10) NOT NULL,
        last_name         VARCHAR(50) NOT NULL,
        first_name        VARCHAR(50) NOT NULL,
        gender            VARCHAR(10) NOT NULL,
        dob               DATE NOT NULL,
        nationality       CHAR(2) NOT NULL DEFAULT 'VN',
        document_number   VARCHAR(255) NULL,
        passport_expiry   DATE NULL,
        created_at        DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
        CONSTRAINT fk_saved_passengers_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
        CONSTRAINT chk_saved_passengers_gender CHECK (gender IN ('MALE', 'FEMALE', 'OTHER'))
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);
    await sequelize.query(`CREATE INDEX idx_saved_passengers_user ON saved_passengers(user_id);`);

    // 2. AIRLINES, AIRPORTS, AIRCRAFTS
    await sequelize.query(`
      CREATE TABLE airlines (
        id          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
        code_iata   CHAR(2) NOT NULL UNIQUE,
        name        VARCHAR(120) NOT NULL,
        logo_url    VARCHAR(255) NULL,
        is_active   BOOLEAN NOT NULL DEFAULT TRUE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);

    await sequelize.query(`
      CREATE TABLE airports (
        id            BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
        code_iata     CHAR(3) NOT NULL UNIQUE,
        city_name     VARCHAR(100) NOT NULL,
        airport_name  VARCHAR(150) NOT NULL,
        country_code  CHAR(2) NOT NULL,
        timezone      VARCHAR(50) NOT NULL
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);
    await sequelize.query(`CREATE INDEX idx_airports_search ON airports(code_iata, city_name);`);

    await sequelize.query(`
      CREATE TABLE aircrafts (
        id               BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
        airline_id       BIGINT UNSIGNED NOT NULL,
        model_name       VARCHAR(80) NOT NULL,
        seat_capacity    INT NOT NULL,
        seat_map_config  JSON NOT NULL,
        CONSTRAINT fk_aircrafts_airline FOREIGN KEY (airline_id) REFERENCES airlines(id) ON DELETE RESTRICT,
        CONSTRAINT chk_aircrafts_capacity CHECK (seat_capacity > 0)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);

    // 3. FLIGHTS, FARE CLASSES & SEAT INVENTORIES
    await sequelize.query(`
      CREATE TABLE flights (
        id                    BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
        flight_number         VARCHAR(15) NOT NULL,
        airline_id            BIGINT UNSIGNED NOT NULL,
        aircraft_id           BIGINT UNSIGNED NOT NULL,
        departure_airport_id  BIGINT UNSIGNED NOT NULL,
        arrival_airport_id    BIGINT UNSIGNED NOT NULL,
        departure_terminal    VARCHAR(10) NULL,
        arrival_terminal      VARCHAR(10) NULL,
        departure_time        DATETIME(3) NOT NULL,
        arrival_time          DATETIME(3) NOT NULL,
        status                VARCHAR(20) NOT NULL DEFAULT 'ON_TIME',
        created_at            DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
        updated_at            DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
        CONSTRAINT fk_flights_airline FOREIGN KEY (airline_id) REFERENCES airlines(id) ON DELETE RESTRICT,
        CONSTRAINT fk_flights_aircraft FOREIGN KEY (aircraft_id) REFERENCES aircrafts(id) ON DELETE RESTRICT,
        CONSTRAINT fk_flights_dep_airport FOREIGN KEY (departure_airport_id) REFERENCES airports(id) ON DELETE RESTRICT,
        CONSTRAINT fk_flights_arr_airport FOREIGN KEY (arrival_airport_id) REFERENCES airports(id) ON DELETE RESTRICT,
        CONSTRAINT chk_flight_status CHECK (status IN ('ON_TIME', 'DELAYED', 'CANCELLED', 'DEPARTED')),
        CONSTRAINT chk_flight_airports CHECK (departure_airport_id <> arrival_airport_id),
        CONSTRAINT chk_flight_times CHECK (arrival_time > departure_time)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);
    await sequelize.query(
      `CREATE INDEX idx_flights_search ON flights(departure_airport_id, arrival_airport_id, departure_time, status);`,
    );

    await sequelize.query(`
      CREATE TABLE flight_fare_classes (
        id                  BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
        flight_id           BIGINT UNSIGNED NOT NULL,
        cabin_class         VARCHAR(20) NOT NULL,
        class_code          VARCHAR(20) NOT NULL,
        fare_family_name    VARCHAR(80) NOT NULL,
        base_fare           DECIMAL(15, 2) NOT NULL,
        tax_amount          DECIMAL(15, 2) NOT NULL DEFAULT 0.00,
        surcharge           DECIMAL(15, 2) NOT NULL DEFAULT 0.00,
        carry_on_kg         INT NOT NULL DEFAULT 7,
        checked_baggage_kg  INT NOT NULL DEFAULT 0,
        refundable          BOOLEAN NOT NULL DEFAULT FALSE,
        exchangeable        BOOLEAN NOT NULL DEFAULT TRUE,
        refund_fee          DECIMAL(15, 2) NOT NULL DEFAULT 0.00,
        exchange_fee        DECIMAL(15, 2) NOT NULL DEFAULT 0.00,
        seats_capacity      INT NOT NULL,
        seats_available     INT NOT NULL,
        version             BIGINT NOT NULL DEFAULT 0,
        CONSTRAINT fk_fare_classes_flight FOREIGN KEY (flight_id) REFERENCES flights(id) ON DELETE CASCADE,
        CONSTRAINT uq_flight_fare_code UNIQUE (flight_id, class_code),
        CONSTRAINT chk_fare_cabin CHECK (cabin_class IN ('ECONOMY', 'PREMIUM_ECONOMY', 'BUSINESS', 'FIRST')),
        CONSTRAINT chk_fare_base CHECK (base_fare >= 0),
        CONSTRAINT chk_fare_seats_cap CHECK (seats_capacity >= 0),
        CONSTRAINT chk_fare_seats_avail CHECK (seats_available >= 0)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);

    await sequelize.query(`
      CREATE TABLE seat_inventories (
        id           BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
        flight_id    BIGINT UNSIGNED NOT NULL,
        seat_number  VARCHAR(5) NOT NULL,
        cabin_class  VARCHAR(20) NOT NULL,
        seat_type    VARCHAR(20) NOT NULL DEFAULT 'STANDARD',
        extra_fee    DECIMAL(15, 2) NOT NULL DEFAULT 0.00,
        status       VARCHAR(20) NOT NULL DEFAULT 'AVAILABLE',
        version      BIGINT NOT NULL DEFAULT 0,
        CONSTRAINT fk_seat_inv_flight FOREIGN KEY (flight_id) REFERENCES flights(id) ON DELETE CASCADE,
        CONSTRAINT uq_flight_seat UNIQUE (flight_id, seat_number),
        CONSTRAINT chk_seat_type CHECK (seat_type IN ('STANDARD', 'EXTRA_LEGROOM', 'EXIT_ROW', 'FRONT')),
        CONSTRAINT chk_seat_status CHECK (status IN ('AVAILABLE', 'LOCKED', 'BOOKED', 'BLOCKED'))
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);
    await sequelize.query(
      `CREATE INDEX idx_seat_inv_flight_status ON seat_inventories(flight_id, status);`,
    );

    // 4. PROMOTIONS (VOUCHERS)
    await sequelize.query(`
      CREATE TABLE promotions (
        id               BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
        code             VARCHAR(40) NOT NULL UNIQUE,
        discount_type    VARCHAR(20) NOT NULL,
        discount_value   DECIMAL(15, 2) NOT NULL,
        min_order_value  DECIMAL(15, 2) NOT NULL DEFAULT 0.00,
        max_discount     DECIMAL(15, 2) NULL,
        usage_limit      INT NOT NULL,
        used_count       INT NOT NULL DEFAULT 0,
        start_date       DATETIME(3) NOT NULL,
        end_date         DATETIME(3) NOT NULL,
        is_active        BOOLEAN NOT NULL DEFAULT TRUE,
        CONSTRAINT chk_promo_type CHECK (discount_type IN ('FIXED', 'PERCENT')),
        CONSTRAINT chk_promo_value CHECK (discount_value > 0),
        CONSTRAINT chk_promo_limit CHECK (usage_limit > 0),
        CONSTRAINT chk_promo_dates CHECK (end_date > start_date)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);

    // 5. BOOKINGS, SEGMENTS, PASSENGERS, TICKETS, ANCILLARIES
    await sequelize.query(`
      CREATE TABLE bookings (
        id                 BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
        booking_code       CHAR(6) NOT NULL UNIQUE,
        user_id            BIGINT UNSIGNED NULL,
        promotion_id       BIGINT UNSIGNED NULL,
        contact_full_name  VARCHAR(120) NOT NULL,
        contact_email      VARCHAR(120) NOT NULL,
        contact_phone      VARCHAR(20) NOT NULL,
        status             VARCHAR(30) NOT NULL DEFAULT 'PENDING_PAYMENT',
        total_base_fare    DECIMAL(15, 2) NOT NULL DEFAULT 0.00,
        total_tax          DECIMAL(15, 2) NOT NULL DEFAULT 0.00,
        total_service_fee  DECIMAL(15, 2) NOT NULL DEFAULT 0.00,
        total_ancillary    DECIMAL(15, 2) NOT NULL DEFAULT 0.00,
        discount_amount    DECIMAL(15, 2) NOT NULL DEFAULT 0.00,
        grand_total        DECIMAL(15, 2) NOT NULL,
        currency           CHAR(3) NOT NULL DEFAULT 'VND',
        idempotency_key    VARCHAR(64) NOT NULL UNIQUE,
        ttl_expires_at     DATETIME(3) NOT NULL,
        vat_invoice_info   JSON NULL,
        created_at         DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
        updated_at         DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
        CONSTRAINT fk_bookings_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT,
        CONSTRAINT fk_bookings_promotion FOREIGN KEY (promotion_id) REFERENCES promotions(id) ON DELETE RESTRICT,
        CONSTRAINT chk_bookings_status CHECK (status IN (
          'DRAFT', 'PENDING_PAYMENT', 'PAID_PENDING_TICKET',
          'TICKETED', 'TICKETING_FAILED', 'LATE_PAYMENT',
          'EXPIRED', 'CANCELLED', 'SCHEDULE_CHANGED',
          'CHANGE_REQUESTED', 'EXCHANGED',
          'REFUND_REQUESTED', 'REFUNDED'
        )),
        CONSTRAINT chk_bookings_grand_total CHECK (grand_total >= 0)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);
    await sequelize.query(
      `CREATE INDEX idx_bookings_status_ttl ON bookings(status, ttl_expires_at);`,
    );
    await sequelize.query(
      `CREATE INDEX idx_bookings_user ON bookings(user_id, created_at DESC);`,
    );
    await sequelize.query(
      `CREATE INDEX idx_bookings_contact_email ON bookings(contact_email);`,
    );

    await sequelize.query(`
      CREATE TABLE booking_segments (
        id             BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
        booking_id     BIGINT UNSIGNED NOT NULL,
        flight_id      BIGINT UNSIGNED NOT NULL,
        fare_class_id  BIGINT UNSIGNED NOT NULL,
        segment_order  INT NOT NULL,
        CONSTRAINT fk_bseg_booking FOREIGN KEY (booking_id) REFERENCES bookings(id) ON DELETE CASCADE,
        CONSTRAINT fk_bseg_flight FOREIGN KEY (flight_id) REFERENCES flights(id) ON DELETE RESTRICT,
        CONSTRAINT fk_bseg_fare_class FOREIGN KEY (fare_class_id) REFERENCES flight_fare_classes(id) ON DELETE RESTRICT,
        CONSTRAINT chk_bseg_order CHECK (segment_order >= 1)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);
    await sequelize.query(
      `CREATE INDEX idx_booking_segments_booking ON booking_segments(booking_id);`,
    );

    await sequelize.query(`
      CREATE TABLE booking_passengers (
        id                    BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
        booking_id            BIGINT UNSIGNED NOT NULL,
        passenger_type        VARCHAR(10) NOT NULL,
        title                 VARCHAR(10) NOT NULL,
        last_name             VARCHAR(50) NOT NULL,
        first_name            VARCHAR(50) NOT NULL,
        dob                   DATE NOT NULL,
        gender                VARCHAR(10) NOT NULL,
        nationality           CHAR(2) NOT NULL DEFAULT 'VN',
        document_number       VARCHAR(255) NULL,
        passport_expiry       DATE NULL,
        accompanying_adt_id   BIGINT UNSIGNED NULL,
        CONSTRAINT fk_bpax_booking FOREIGN KEY (booking_id) REFERENCES bookings(id) ON DELETE CASCADE,
        CONSTRAINT fk_bpax_accompanying_adt FOREIGN KEY (accompanying_adt_id) REFERENCES booking_passengers(id) ON DELETE RESTRICT,
        CONSTRAINT chk_bpax_type CHECK (passenger_type IN ('ADT', 'CHD', 'INF'))
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);
    await sequelize.query(
      `CREATE INDEX idx_booking_passengers_booking ON booking_passengers(booking_id);`,
    );

    // Functional index with information_schema.STATISTICS guard (AGENTS.md)
    const [existingStats] = await sequelize.query(`
      SELECT 1 AS found
      FROM information_schema.STATISTICS
      WHERE TABLE_SCHEMA = DATABASE()
        AND TABLE_NAME = 'booking_passengers'
        AND INDEX_NAME = 'idx_booking_passengers_lastname'
      LIMIT 1;
    `);
    if (Array.isArray(existingStats) && existingStats.length === 0) {
      await sequelize.query(
        `CREATE INDEX idx_booking_passengers_lastname ON booking_passengers((UPPER(last_name)));`,
      );
    }

    await sequelize.query(`
      CREATE TABLE tickets (
        id                    BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
        booking_passenger_id  BIGINT UNSIGNED NOT NULL,
        booking_segment_id    BIGINT UNSIGNED NOT NULL,
        ticket_number         CHAR(13) NOT NULL UNIQUE,
        status                VARCHAR(20) NOT NULL DEFAULT 'ISSUED',
        issued_at             DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
        CONSTRAINT fk_tickets_passenger FOREIGN KEY (booking_passenger_id) REFERENCES booking_passengers(id) ON DELETE CASCADE,
        CONSTRAINT fk_tickets_segment FOREIGN KEY (booking_segment_id) REFERENCES booking_segments(id) ON DELETE CASCADE,
        CONSTRAINT chk_tickets_status CHECK (status IN ('ISSUED', 'VOID', 'REFUNDED', 'EXCHANGED'))
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);

    await sequelize.query(`
      CREATE TABLE booking_ancillaries (
        id                    BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
        booking_passenger_id  BIGINT UNSIGNED NOT NULL,
        booking_segment_id    BIGINT UNSIGNED NOT NULL,
        ancillary_type        VARCHAR(20) NOT NULL,
        ancillary_code        VARCHAR(40) NOT NULL,
        amount                DECIMAL(15, 2) NOT NULL,
        details               JSON NULL,
        CONSTRAINT fk_banc_passenger FOREIGN KEY (booking_passenger_id) REFERENCES booking_passengers(id) ON DELETE CASCADE,
        CONSTRAINT fk_banc_segment FOREIGN KEY (booking_segment_id) REFERENCES booking_segments(id) ON DELETE CASCADE,
        CONSTRAINT chk_banc_type CHECK (ancillary_type IN ('BAGGAGE', 'SEAT', 'MEAL', 'INSURANCE')),
        CONSTRAINT chk_banc_amount CHECK (amount >= 0)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);

    // 6. PAYMENTS & REFUND/EXCHANGE REQUESTS
    await sequelize.query(`
      CREATE TABLE payments (
        id                  BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
        booking_id          BIGINT UNSIGNED NOT NULL,
        payment_gateway     VARCHAR(30) NOT NULL,
        transaction_ref     VARCHAR(100) NOT NULL UNIQUE,
        gateway_trans_id    VARCHAR(100) NULL,
        idempotency_key     VARCHAR(64) NOT NULL UNIQUE,
        amount              DECIMAL(15, 2) NOT NULL,
        status              VARCHAR(20) NOT NULL DEFAULT 'PENDING',
        raw_callback        JSON NULL,
        paid_at             DATETIME(3) NULL,
        created_at          DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
        CONSTRAINT fk_payments_booking FOREIGN KEY (booking_id) REFERENCES bookings(id) ON DELETE RESTRICT,
        CONSTRAINT chk_payments_amount CHECK (amount > 0),
        CONSTRAINT chk_payments_status CHECK (status IN ('PENDING', 'SUCCESS', 'FAILED', 'REFUNDED'))
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);
    await sequelize.query(`CREATE INDEX idx_payments_booking ON payments(booking_id);`);

    await sequelize.query(`
      CREATE TABLE refund_exchange_requests (
        id                BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
        booking_id        BIGINT UNSIGNED NOT NULL,
        request_type      VARCHAR(20) NOT NULL,
        is_involuntary    BOOLEAN NOT NULL DEFAULT FALSE,
        penalty_fee       DECIMAL(15, 2) NOT NULL DEFAULT 0.00,
        fare_difference   DECIMAL(15, 2) NOT NULL DEFAULT 0.00,
        refund_amount     DECIMAL(15, 2) NOT NULL DEFAULT 0.00,
        reason            TEXT NOT NULL,
        status            VARCHAR(30) NOT NULL DEFAULT 'PENDING',
        approved_by       BIGINT UNSIGNED NULL,
        staff_note        TEXT NULL,
        created_at        DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
        updated_at        DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
        CONSTRAINT fk_refund_req_booking FOREIGN KEY (booking_id) REFERENCES bookings(id) ON DELETE RESTRICT,
        CONSTRAINT fk_refund_req_approver FOREIGN KEY (approved_by) REFERENCES users(id) ON DELETE RESTRICT,
        CONSTRAINT chk_refund_req_type CHECK (request_type IN ('REFUND', 'EXCHANGE')),
        CONSTRAINT chk_refund_req_status CHECK (status IN ('PENDING', 'APPROVED_REFUNDING', 'COMPLETED', 'REJECTED'))
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);
    await sequelize.query(
      `CREATE INDEX idx_refund_req_status ON refund_exchange_requests(status, created_at);`,
    );

    // 7. AUDIT LOGS (APPEND-ONLY)
    await sequelize.query(`
      CREATE TABLE audit_logs (
        id           BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
        user_id      BIGINT UNSIGNED NULL,
        action       VARCHAR(60) NOT NULL,
        entity_name  VARCHAR(60) NOT NULL,
        entity_id    BIGINT UNSIGNED NOT NULL,
        old_values   JSON NULL,
        new_values   JSON NULL,
        ip_address   VARCHAR(45) NULL,
        created_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
        CONSTRAINT fk_audit_logs_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);
    await sequelize.query(
      `CREATE INDEX idx_audit_entity ON audit_logs(entity_name, entity_id, created_at DESC);`,
    );
  },

  async down(queryInterface) {
    const { sequelize } = queryInterface;
    const tables = [
      'audit_logs',
      'refund_exchange_requests',
      'payments',
      'booking_ancillaries',
      'tickets',
      'booking_passengers',
      'booking_segments',
      'bookings',
      'promotions',
      'seat_inventories',
      'flight_fare_classes',
      'flights',
      'aircrafts',
      'airports',
      'airlines',
      'saved_passengers',
      'users',
    ];
    for (const table of tables) {
      await sequelize.query(`DROP TABLE IF EXISTS ${table};`);
    }
  },
};
