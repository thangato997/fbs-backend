'use strict';

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface) {
    const { sequelize } = queryInterface;

    // 1. Create auth_tokens table (OTP_VERIFY, RESET_PASSWORD, REFRESH)
    await sequelize.query(`
      CREATE TABLE auth_tokens (
        id          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
        user_id     BIGINT UNSIGNED NOT NULL,
        token_type  VARCHAR(30) NOT NULL,
        token_hash  VARCHAR(255) NOT NULL,
        expires_at  DATETIME(3) NOT NULL,
        used_at     DATETIME(3) NULL,
        revoked_at  DATETIME(3) NULL,
        created_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
        CONSTRAINT fk_auth_tokens_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
        CONSTRAINT chk_auth_tokens_type CHECK (token_type IN ('OTP_VERIFY', 'RESET_PASSWORD', 'REFRESH'))
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);
    await sequelize.query(
      `CREATE INDEX idx_auth_tokens_user_type ON auth_tokens(user_id, token_type);`,
    );
    await sequelize.query(
      `CREATE INDEX idx_auth_tokens_hash ON auth_tokens(token_hash);`,
    );
    await sequelize.query(
      `CREATE INDEX idx_auth_tokens_expires ON auth_tokens(expires_at);`,
    );

    // 2. Align saved_passengers: add document_type & loyalty_card_number
    await sequelize.query(`
      ALTER TABLE saved_passengers
        ADD COLUMN document_type VARCHAR(20) NOT NULL DEFAULT 'PASSPORT' AFTER nationality,
        ADD COLUMN loyalty_card_number VARCHAR(40) NULL AFTER passport_expiry,
        ADD CONSTRAINT chk_saved_passengers_doc_type CHECK (document_type IN ('CCCD', 'PASSPORT', 'BIRTH_CERT'));
    `);

    // 3. Align flights: add delay_minutes
    await sequelize.query(`
      ALTER TABLE flights
        ADD COLUMN delay_minutes INT NOT NULL DEFAULT 0 AFTER status,
        ADD CONSTRAINT chk_flights_delay_minutes CHECK (delay_minutes >= 0);
    `);

    // 4. Align flight_fare_classes: add is_popular & seat_selection_free
    await sequelize.query(`
      ALTER TABLE flight_fare_classes
        ADD COLUMN is_popular BOOLEAN NOT NULL DEFAULT FALSE AFTER fare_family_name,
        ADD COLUMN seat_selection_free BOOLEAN NOT NULL DEFAULT FALSE AFTER checked_baggage_kg;
    `);
  },

  async down(queryInterface) {
    const { sequelize } = queryInterface;

    await sequelize.query(`
      ALTER TABLE flight_fare_classes
        DROP COLUMN seat_selection_free,
        DROP COLUMN is_popular;
    `);

    await sequelize.query(`
      ALTER TABLE flights
        DROP CHECK chk_flights_delay_minutes,
        DROP COLUMN delay_minutes;
    `);

    await sequelize.query(`
      ALTER TABLE saved_passengers
        DROP CHECK chk_saved_passengers_doc_type,
        DROP COLUMN loyalty_card_number,
        DROP COLUMN document_type;
    `);

    await sequelize.query(`DROP TABLE IF EXISTS auth_tokens;`);
  },
};
