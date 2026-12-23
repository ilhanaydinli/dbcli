# 🗄️ dbcli

**Clone, rename, import and export PostgreSQL, MySQL, MariaDB, MongoDB and SQL Server databases from one interactive terminal menu.** No flags to remember.

![dbcli cloning and renaming a PostgreSQL database](https://raw.githubusercontent.com/ilhanaydinli/dbcli/main/assets/demo.gif)

```bash
bun install -g @ilhanaydinli/dbcli
dbcli
```

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](https://opensource.org/licenses/MIT)
[![npm version](https://img.shields.io/npm/v/@ilhanaydinli/dbcli.svg)](https://www.npmjs.com/package/@ilhanaydinli/dbcli)

## 🤔 Why dbcli?

- **One menu for five databases.** The same steps work everywhere, instead of a different set of commands for each engine.
- **Clone and rename without the ritual.** On PostgreSQL, rename and drop close the open sessions for you. No more `database is being accessed by other users`.
- **Your native tools do the work.** Dumps come from `pg_dump`, `mysqldump` and `mongodump`, so the files are standard. SQL Server needs no client tools at all.
- **Passwords stay out of the config file.** They are stored in your operating system's credential store. The exception is a password written inside a MongoDB URI.

---

## ✨ Features

| Feature                      | Description                                                              |
| ---------------------------- | ------------------------------------------------------------------------ |
| 🔌 **Connection Management** | Save, edit, and manage multiple database configurations                  |
| 📥 **Import**                | Import dump files with optional DB reset, elapsed time display           |
| 📤 **Export**                | Backup databases with directory picker and persistent last-used path     |
| 🗃️ **Database Operations**   | Create, clone, rename, and drop databases                                |
| ⚙️ **Config Import/Export**  | Backup and restore connection settings (encrypted or plain)              |
| ⚡ **Fast Import Mode**      | LOCAL PostgreSQL only — aggressive server tuning for large dump imports  |

---

## 📦 Installation

### Prerequisites

- [Bun](https://bun.sh) 1.0 or newer
- Database client tools for your target database:
    - **PostgreSQL:** `psql`, `pg_dump` (+ `pg_ctl`, `perl` for Fast Import Mode)
    - **MySQL/MariaDB:** `mysql`, `mysqldump`
    - **MongoDB:** `mongosh`, `mongodump`, `mongorestore`
    - **SQL Server:** none — uses the bundled `mssql` driver, no system tools required

### Install globally

```bash
bun install -g @ilhanaydinli/dbcli
```

---

## 🚀 Usage

```bash
dbcli
```

### Main Menu

```
┌  v1.12.0 · Esc: back · Ctrl+C: exit
│
◆  Main Menu
│  ● Import Database (Import a SQL file to a database)
│  ○ Export Database
│  ○ Manage Databases
│  ○ Manage Connections
│  ○ Settings
│  ○ Exit
└
```

Esc goes back one step everywhere and cancels a slow connection attempt. Ctrl+C exits.

---

## 📖 Commands

### 🔌 Manage Connections

Add, edit, list, or remove database connection configurations.

### 📥 Import Database

1. Select a saved connection
2. Select target database (or create a new one)
3. Pick a dump file using the interactive directory browser (remembers last-used path)
4. Optionally reset the database before import
5. Import executes using native database tools with elapsed time display

### 📤 Export Database

1. Select a saved connection
2. Select target database
3. Pick an output directory using the interactive directory browser (remembers last-used path)
4. Enter the output filename
5. Export creates a dump file using native tools with elapsed time display

### 🗃️ Manage Databases

Manage databases on a selected connection:

- **Create** — Create a new database
- **Clone** — Duplicate an existing database. On PostgreSQL the source must have no open sessions
- **Rename** — Rename a database. On PostgreSQL and SQL Server this disconnects its open sessions
- **Delete** — Delete a database (with confirmation). Also disconnects open sessions on PostgreSQL and SQL Server

### ⚙️ Settings

- **Toggle Verbose Mode** — Show/hide detailed command output
- **Toggle Fast Import Mode** — LOCAL PostgreSQL only: aggressive server optimizations for large imports
- **Toggle Skip Indexes** — LOCAL PostgreSQL only: skip secondary indexes during import (~45% faster)
- **Export Config** — Save connections to an encrypted or plain JSON file
- **Import Config** — Load connections from a JSON file

---

## ⚡ Fast Import Mode (LOCAL PostgreSQL only)

Dramatically speeds up large dump imports on a **local** PostgreSQL instance. Does **not** work with managed databases (Cloud SQL, RDS, Supabase, etc.).

Enable in **Settings → Toggle Fast Import Mode**.

| Setting                 | Normal    | Fast Mode |
| ----------------------- | --------- | --------- |
| fsync                   | on        | off       |
| full_page_writes        | on        | off       |
| wal_level               | replica   | minimal   |
| synchronous_commit      | on        | off       |
| autovacuum              | on        | off       |
| max_wal_size            | 1GB       | 64GB      |
| shared_buffers          | default   | RAM / 4   |
| Import wrapped in 1 txn | no        | yes       |
| PG restarted (×2)       | no        | yes       |

> ⚠️ A crash during import may corrupt the database. Use only on local dev or throwaway databases.

### Skip Indexes

Enable in **Settings → Toggle Skip Indexes** (requires Fast Import Mode ON).

Drops secondary `CREATE INDEX` statements during import while preserving `PRIMARY KEY` and `UNIQUE` indexes. Reduces import time by ~45% on large dumps. Queries will use sequential scans until indexes are rebuilt manually.

---

## 🗃️ Supported Databases

| Database      | Status       | Import | Export | Manage |
| ------------- | ------------ | ------ | ------ | ------ |
| PostgreSQL    | ✅ Supported | ✅     | ✅     | ✅     |
| MongoDB       | ✅ Supported | ✅     | ✅     | ✅     |
| MySQL         | ✅ Supported | ✅     | ✅     | ✅     |
| MariaDB       | ✅ Supported | ✅     | ✅     | ✅     |
| MS SQL Server | ✅ Supported | ✅     | ✅     | ✅     |

### MySQL / MariaDB notes

- Clone and rename copy tables, views, triggers, stored routines and events.
- **Export does not include stored routines and events.**

### MongoDB notes

- Authentication database (`authSource`): MongoDB's own tools authenticate against the database they operate on, not against `admin`. A user created in `admin` therefore fails when exporting some other database, while a user created inside a single database fails when listing databases.
- dbcli detects the correct `authSource` when a connection is added or edited, and stores it on the connection so every later operation uses the same one. Detection tries `admin` first, then the connection's default database.
- Operations also recover on their own: if an export, import, or database listing fails to authenticate, dbcli detects the working `authSource`, retries once, and saves it to the connection — so already-saved connections repair themselves on first use.
- Leave the **Auth Source** prompt empty to detect it automatically, or enter a value to pin it.
- An `authSource` already present in a connection URI is respected and never overwritten.

### SQL Server notes

- Authentication: SQL Server Authentication only (Windows Auth not yet supported).
- Export format: `.sql` containing `CREATE TABLE`, `INSERT INTO`, indexes, foreign keys, CHECK constraints, computed columns, and `DBCC CHECKIDENT` reseed for IDENTITY columns.
- Dump scope covers **tables, primary keys, unique indexes, foreign keys, CHECK constraints, computed columns, multiple schemas, and identity reseed**. Non-unique indexes, views, stored procedures, triggers, and functions are **not included** in dumps. Clone uses the same dump, so the same limits apply.
- Verified against SQL Server 2017 and 2022 (Linux Docker). Should also work on 2014/2016 since all queries use `sys.*` views available since 2005, but not empirically tested.
- Connection URL formats accepted: `mssql://user:pass@host:1433/database` or `sqlserver://...`.

---

## ⭐ Support

If dbcli saves you time, a star helps other people find it. Bugs and ideas are welcome in [issues](https://github.com/ilhanaydinli/dbcli/issues).

---

## 📜 License

This project is licensed under the MIT License — see the [LICENSE](LICENSE) file for details.
