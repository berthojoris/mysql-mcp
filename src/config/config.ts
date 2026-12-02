import dotenv from 'dotenv';
import path from 'path';

// Load environment variables from .env file
dotenv.config();

export interface DatabaseConfig {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
  allowedDatabases: string[];
  allowedDatabasesPermissions: string[];
}

export const dbConfig: DatabaseConfig = {
  host: process.env.DB_HOST || 'localhost',
  port: parseInt(process.env.DB_PORT || '3306', 10),
  user: process.env.DB_USER || 'root',
  password: process.env.DB_PASSWORD || '',
  // Empty means no database selected; never default to the mysql system schema
  database: process.env.DB_NAME || '',
  allowedDatabases: (process.env.MCP_ALLOWED_DATABASES || '')
    .split(',')
    .map((database) => database.trim())
    .filter(Boolean),
  allowedDatabasesPermissions: (process.env.MCP_ALLOWED_DATABASES_PERMISSIONS || '')
    .split(',')
    .map((permission) => permission.trim().toLowerCase())
    .filter(Boolean),
};

export default {
  database: dbConfig,
};
