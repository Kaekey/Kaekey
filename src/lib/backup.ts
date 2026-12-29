// Full keyboard configuration backup / export / import (JSON).
// Works across drivers (Epomaker, AULA, SayoDevice, Demo, LocalServer) by checking driver.capabilities.
// Separated into three stages under ./backup/: structural validation (schema.ts), read-only target
// preparation (prepare.ts), and ordered execution / export / profile cloning (execute.ts).
// Framework-free and Node-compatible.

export {
  BACKUP_FORMAT,
  BACKUP_VERSION,
  BackupExecutionError,
  BackupValidationError,
  validateBackup,
  type ExportOptions,
  type ImportResult,
  type KaekeyBackup,
  type PreparedBackupImport,
  type PreparedBackupStep,
} from "./backup/schema.ts";
export { prepareBackupImport } from "./backup/prepare.ts";
export { cloneProfile, executePreparedImport, exportBackup, importBackup } from "./backup/execute.ts";
