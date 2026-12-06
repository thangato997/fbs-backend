const path = require('node:path');

module.exports = {
  config: path.resolve(__dirname, 'src/database/config.cjs'),
  'migrations-path': path.resolve(__dirname, 'src/database/migrations'),
  'seeders-path': path.resolve(__dirname, 'src/database/seeders'),
  'models-path': path.resolve(__dirname, 'src/database/models'),
};
