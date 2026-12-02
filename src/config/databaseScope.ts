import { dbConfig } from "./config";
import { ToolCategory } from "./featureConfig";

export interface DatabaseAccessResult {
  valid: boolean;
  database: string;
  error?: string;
}

export const getAllowedDatabases = (): string[] =>
  [...new Set([dbConfig.database, ...dbConfig.allowedDatabases].filter(Boolean))];

export const isPrimaryDatabase = (database: string): boolean =>
  Boolean(dbConfig.database) && database === dbConfig.database;

export const isDatabaseAllowed = (database: string): boolean =>
  getAllowedDatabases().includes(database);

export const isDatabaseOperationAllowed = (
  database: string,
  requiredCategories: ToolCategory[],
): boolean => {
  if (!isDatabaseAllowed(database)) return false;
  if (isPrimaryDatabase(database)) return true;

  const secondaryPermissions = dbConfig.allowedDatabasesPermissions;
  if (!secondaryPermissions || secondaryPermissions.length === 0) {
    return true;
  }
  if (secondaryPermissions.includes("all")) {
    return true;
  }

  return requiredCategories.some((category) =>
    secondaryPermissions.includes(category.toLowerCase()),
  );
};

export const validateDatabaseAccess = (
  requestedDatabase?: string,
  requiredCategories?: ToolCategory[],
): DatabaseAccessResult => {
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
  if (
    requiredCategories &&
    requiredCategories.length > 0 &&
    !isDatabaseOperationAllowed(database, requiredCategories)
  ) {
    const required = requiredCategories.map((c) => `'${c}'`).join(" or ");
    return {
      valid: false,
      database: "",
      error: `Permission denied: Secondary database '${database}' does not allow this operation (requires ${required} in --databases-permissions).`,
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
