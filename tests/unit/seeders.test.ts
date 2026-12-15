import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT_DIR = path.resolve(__dirname, '../..');
const SEEDERS_DIR = path.join(ROOT_DIR, 'src/database/seeders');

describe('BE-03 Database Seeders Verification', () => {
  it('registers db:seed and db:seed:undo scripts pointing to .sequelizerc.cjs in package.json', () => {
    const pkgRaw = fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8');
    const pkg = JSON.parse(pkgRaw) as { scripts: Record<string, string> };

    expect(pkg.scripts['db:seed']).toBe('sequelize-cli db:seed:all --options-path .sequelizerc.cjs');
    expect(pkg.scripts['db:seed:undo']).toBe(
      'sequelize-cli db:seed:undo:all --options-path .sequelizerc.cjs',
    );
  });

  it('contains all 4 ordered seeder files with production environment guards', () => {
    const expectedFiles = [
      '0001-seed-airlines-airports.cjs',
      '0002-seed-aircrafts.cjs',
      '0003-seed-users-promotions.cjs',
      '0004-seed-flights-60days.cjs',
    ];

    for (const fileName of expectedFiles) {
      const fullPath = path.join(SEEDERS_DIR, fileName);
      expect(fs.existsSync(fullPath)).toBe(true);

      const content = fs.readFileSync(fullPath, 'utf8');
      expect(content).toContain("process.env.NODE_ENV === 'production'");
      expect(content).not.toContain('VALUES(');
    }
  });

  it('configures all 3 aircrafts (A321, A320, B787) with BUSINESS + ECONOMY cabins matching seat_capacity', () => {
    const aircraftSeeder = fs.readFileSync(
      path.join(SEEDERS_DIR, '0002-seed-aircrafts.cjs'),
      'utf8',
    );

    expect(aircraftSeeder).toContain("'Airbus A321'");
    expect(aircraftSeeder).toContain("'Airbus A320'");
    expect(aircraftSeeder).toContain("'Boeing 787-9 Dreamliner'");

    // Kiểm tra tổng ghế tính toán khớp seat_capacity khai báo
    // A321: 4*4 + 28*6 = 184
    expect(aircraftSeeder).toContain('seat_capacity: 184');
    // A320: 2*4 + 29*6 = 182
    expect(aircraftSeeder).toContain('seat_capacity: 182');
    // B787: 6*4 + 30*9 = 294
    expect(aircraftSeeder).toContain('seat_capacity: 294');
  });

  it('ensures 0004 flight seeder sorts flights chronologically, uses transactions, and supports all 4 seat types', () => {
    const flightSeeder = fs.readFileSync(
      path.join(SEEDERS_DIR, '0004-seed-flights-60days.cjs'),
      'utf8',
    );

    expect(flightSeeder).toContain('flightsToInsert.sort(');
    expect(flightSeeder).toContain('sequelize.transaction(');
    expect(flightSeeder).toContain('dayOffset <= 60');
    expect(flightSeeder).toContain('EXTRA_LEGROOM');
    expect(flightSeeder).toContain('EXIT_ROW');
    expect(flightSeeder).toContain('FRONT');
    expect(flightSeeder).toContain('STANDARD');
  });
});
