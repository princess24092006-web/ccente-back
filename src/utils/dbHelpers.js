const { query } = require('../config/db');

const _columnCache = new Map();
const _tableCache = new Map();

async function hasColumn(tableName, columnName, dbClient = null) {
  const key = `${tableName}.${columnName}`;
  if (_columnCache.has(key)) {
    return _columnCache.get(key);
  }
  const runner = dbClient ? dbClient.query.bind(dbClient) : query;
  const res = await runner(
    `SELECT 1
       FROM information_schema.columns
      WHERE table_schema = 'public'
        AND table_name = $1
        AND column_name = $2
      LIMIT 1`,
    [tableName, columnName]
  );
  const exists = res.rows.length > 0;
  _columnCache.set(key, exists);
  return exists;
}

async function hasTable(tableName, dbClient = null) {
  if (_tableCache.has(tableName)) {
    return _tableCache.get(tableName);
  }
  const runner = dbClient ? dbClient.query.bind(dbClient) : query;
  const res = await runner(
    `SELECT 1
       FROM information_schema.tables
      WHERE table_schema = 'public'
        AND table_name = $1
      LIMIT 1`,
    [tableName]
  );
  const exists = res.rows.length > 0;
  _tableCache.set(tableName, exists);
  return exists;
}

function clearSchemaCache() {
  _columnCache.clear();
  _tableCache.clear();
}

module.exports = {
  hasColumn,
  hasTable,
  clearSchemaCache,
};
