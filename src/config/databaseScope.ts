import { dbConfig } from "./config";

export interface DatabaseAccessResult {
  valid: boolean;
  database: string;
  error?: string;
}

export const getAllowedDatabases = (): string[] =>
  [...new Set([dbConfig.database, ...dbConfig.allowedDatabases].filter(Boolean))];

export const isDatabaseAllowed = (database: string): boolean =>
  getAllowedDatabases().includes(database);

export const validateDatabaseAccess = (requestedDatabase?: string): DatabaseAccessResult => {
  const database = requestedDatabase || dbConfig.database;
  if (!database) {
    return {
      valid: false,
      database: "",
      error: "No database specified in connection string or database allowlist.",
    };
  }
  if (!isDatabaseAllowed(database)) {
    return {
      valid: false,
      database: "",
      error: `Access denied. Database '${database}' is not in the allowed database list.`,
    };
  }
  return { valid: true, database };
};

export const requireAllowedDatabase = (requestedDatabase?: string): string => {
  const result = validateDatabaseAccess(requestedDatabase);
  if (!result.valid) throw new Error(result.error);
  return result.database;
};

export const quoteDatabaseIdentifier = (database: string): string =>
  `\`${database.replace(/`/g, "``")}\``;
