const migrations = [
  // Version 1 captures the schema used by databases created before versioning.
  (db) => {
    db.exec(`
    CREATE TABLE IF NOT EXISTS teams (
      id TEXT PRIMARY KEY, code_hash TEXT NOT NULL UNIQUE
    );
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL,
      team_id TEXT NOT NULL REFERENCES teams(id), role TEXT NOT NULL CHECK(role IN ('admin','member'))
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS topics (
      id TEXT PRIMARY KEY, team_id TEXT NOT NULL REFERENCES teams(id),
      creator_id TEXT NOT NULL REFERENCES users(id), client_request_id TEXT NOT NULL,
      title TEXT NOT NULL, audience TEXT NOT NULL, requirements TEXT NOT NULL,
      created_at TEXT NOT NULL, deleted_at TEXT,
      UNIQUE (creator_id, client_request_id)
    );
    CREATE INDEX IF NOT EXISTS topics_by_team ON topics(team_id, created_at);
    CREATE TABLE IF NOT EXISTS course_versions (
      id TEXT PRIMARY KEY, topic_id TEXT NOT NULL REFERENCES topics(id) UNIQUE,
      outline_json TEXT, course_json TEXT
    );
    CREATE TRIGGER IF NOT EXISTS immutable_course
      BEFORE UPDATE ON course_versions WHEN OLD.course_json IS NOT NULL
      BEGIN SELECT RAISE(ABORT, 'published course is immutable'); END;
    CREATE TABLE IF NOT EXISTS point_checkpoints (
      version_id TEXT NOT NULL REFERENCES course_versions(id), point_id TEXT NOT NULL,
      point_json TEXT NOT NULL, PRIMARY KEY (version_id, point_id)
    );
    CREATE TABLE IF NOT EXISTS generation_jobs (
      id TEXT PRIMARY KEY, topic_id TEXT NOT NULL REFERENCES topics(id) UNIQUE,
      version_id TEXT NOT NULL REFERENCES course_versions(id) UNIQUE,
      status TEXT NOT NULL DEFAULT 'queued', stage TEXT NOT NULL DEFAULT 'outlining',
      completed_count INTEGER NOT NULL DEFAULT 0, total_count INTEGER NOT NULL DEFAULT 0,
      attempt INTEGER NOT NULL DEFAULT 0, error TEXT, lease_token TEXT, lease_until INTEGER,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS reading_progress (
      user_id TEXT NOT NULL REFERENCES users(id), version_id TEXT NOT NULL REFERENCES course_versions(id),
      point_id TEXT NOT NULL, PRIMARY KEY(user_id, version_id)
    );
    CREATE TABLE IF NOT EXISTS assessments (
      id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES users(id),
      client_request_id TEXT NOT NULL, version_id TEXT NOT NULL REFERENCES course_versions(id),
      topic_id TEXT NOT NULL REFERENCES topics(id), topic_title TEXT NOT NULL, snapshot_json TEXT NOT NULL,
      created_at TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','finishing','completed')),
      current_point_id TEXT, hint_level INTEGER NOT NULL DEFAULT 0 CHECK (hint_level BETWEEN 0 AND 2),
      answer_count INTEGER NOT NULL DEFAULT 0 CHECK (answer_count BETWEEN 0 AND 3),
      end_reason TEXT CHECK (end_reason IN ('early','completed')),
      current_job_id TEXT, deleted_at TEXT, UNIQUE(owner_id, client_request_id)
    );
    CREATE INDEX IF NOT EXISTS assessment_history ON assessments(owner_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS assessment_version_owner ON assessments(owner_id, version_id);
    CREATE TRIGGER IF NOT EXISTS immutable_assessment_snapshot
      BEFORE UPDATE OF version_id, topic_id, topic_title, snapshot_json ON assessments
      BEGIN SELECT RAISE(ABORT, 'assessment snapshot is immutable'); END;
    CREATE TABLE IF NOT EXISTS assessment_turns (
      id TEXT PRIMARY KEY, assessment_id TEXT NOT NULL REFERENCES assessments(id),
      turn_no INTEGER NOT NULL, role TEXT NOT NULL CHECK (role IN ('assistant','learner')),
      kind TEXT NOT NULL CHECK (kind IN ('question','answer','unknown','hint','feedback')),
      content TEXT NOT NULL, point_id TEXT NOT NULL, hint_level INTEGER NOT NULL,
      UNIQUE(assessment_id, turn_no)
    );
    CREATE TABLE IF NOT EXISTS assessment_evaluations (
      assessment_id TEXT NOT NULL REFERENCES assessments(id), point_id TEXT NOT NULL,
      evaluation_json TEXT NOT NULL, PRIMARY KEY(assessment_id, point_id)
    );
    CREATE TABLE IF NOT EXISTS assessment_evaluation_events (
      learner_turn_id TEXT PRIMARY KEY REFERENCES assessment_turns(id), event_json TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS assessment_commands (
      id TEXT PRIMARY KEY, assessment_id TEXT NOT NULL REFERENCES assessments(id),
      client_request_id TEXT NOT NULL, expected_revision INTEGER NOT NULL,
      action TEXT NOT NULL CHECK (action IN ('answer','unknown','hint','finish')),
      point_id TEXT, learner_turn_id TEXT REFERENCES assessment_turns(id), UNIQUE(assessment_id, client_request_id)
    );
    CREATE TABLE IF NOT EXISTS assessment_jobs (
      id TEXT PRIMARY KEY, assessment_id TEXT NOT NULL REFERENCES assessments(id),
      command_id TEXT REFERENCES assessment_commands(id),
      kind TEXT NOT NULL CHECK (kind IN ('question','evaluate','report')),
      status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','failed','completed')),
      attempt INTEGER NOT NULL DEFAULT 0, error TEXT, lease_token TEXT, lease_until INTEGER,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS assessment_jobs_by_status ON assessment_jobs(status, created_at);
    CREATE UNIQUE INDEX IF NOT EXISTS one_open_assessment_job ON assessment_jobs(assessment_id)
      WHERE status != 'completed';
    CREATE TABLE IF NOT EXISTS assessment_reports (
      assessment_id TEXT PRIMARY KEY REFERENCES assessments(id), report_json TEXT NOT NULL
    );
    `);

    const columns = db.prepare("PRAGMA table_info(assessments)").all();
    if (!columns.some(column => column.name === "deleted_at")) {
      db.exec("ALTER TABLE assessments ADD COLUMN deleted_at TEXT");
    }
  },
  (db) => {
    db.exec(`
      ALTER TABLE assessment_jobs ADD COLUMN format_retries INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE assessment_jobs ADD COLUMN format_error TEXT;
      CREATE TABLE IF NOT EXISTS assessment_start_aliases (
        owner_id TEXT NOT NULL REFERENCES users(id), request_id TEXT NOT NULL,
        assessment_id TEXT NOT NULL REFERENCES assessments(id), PRIMARY KEY (owner_id, request_id)
      );
      CREATE TABLE IF NOT EXISTS assessment_mastery (
        assessment_id TEXT PRIMARY KEY REFERENCES assessments(id),
        points_json TEXT NOT NULL, statistics_json TEXT
      );
      CREATE TABLE IF NOT EXISTS assessment_round_checkpoints (
        job_id TEXT PRIMARY KEY REFERENCES assessment_jobs(id), decision_json TEXT NOT NULL
      );
    `);
  },
  (db) => {
    const checks = {
      generation_jobs: "SELECT count(*) FROM generation_jobs g LEFT JOIN course_versions v ON v.id=g.version_id AND v.topic_id=g.topic_id WHERE v.id IS NULL",
      assessments: "SELECT count(*) FROM assessments a LEFT JOIN course_versions v ON v.id=a.version_id AND v.topic_id=a.topic_id WHERE v.id IS NULL",
      current_jobs: "SELECT count(*) FROM assessments a LEFT JOIN assessment_jobs j ON j.id=a.current_job_id AND j.assessment_id=a.id WHERE a.current_job_id IS NOT NULL AND j.id IS NULL",
    };
    const counts = Object.entries(checks).map(([name, sql]) => [name, db.prepare(sql).get()["count(*)"]]);
    if (counts.some(([, n]) => n)) {
      throw new Error("Ownership mismatch: " + counts.map(pair => pair.join("=")).join(", "));
    }

    function guard(table, operation, condition, error) {
      const event = operation.split(" ")[0];
      db.exec(`
        CREATE TRIGGER ${table}_${event}_${error} BEFORE ${operation} ON ${table}
        WHEN ${condition}
        BEGIN SELECT RAISE(ABORT, '${error}'); END;
      `);
    }
    const versionMissing = "NOT EXISTS (SELECT 1 FROM course_versions WHERE id=NEW.version_id AND topic_id=NEW.topic_id)";
    guard("generation_jobs", "INSERT", versionMissing, "topic_version_mismatch");
    guard("generation_jobs", "UPDATE OF version_id, topic_id", versionMissing, "topic_version_mismatch");
    // Version 1 already makes assessment snapshots immutable.
    guard("assessments", "INSERT", versionMissing, "topic_version_mismatch");
    for (const operation of ["INSERT", "UPDATE OF current_job_id, id"]) {
      guard("assessments", operation, `NEW.current_job_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM assessment_jobs WHERE id=NEW.current_job_id AND assessment_id=NEW.id
      )`, "assessment_job_mismatch");
    }
    db.exec("CREATE INDEX assessments_current_job ON assessments(current_job_id) WHERE current_job_id IS NOT NULL");
    // INSERT also covers replacement of a parent with the same ID.
    for (const operation of ["INSERT", "UPDATE OF topic_id"]) {
      guard("course_versions", operation, `
        EXISTS (SELECT 1 FROM generation_jobs WHERE version_id=NEW.id AND topic_id<>NEW.topic_id)
        OR EXISTS (SELECT 1 FROM assessments WHERE version_id=NEW.id AND topic_id<>NEW.topic_id)
      `, "topic_version_mismatch");
    }
    guard("assessment_jobs", "INSERT",
      "EXISTS (SELECT 1 FROM assessments WHERE current_job_id=NEW.id AND id<>NEW.assessment_id)",
      "assessment_job_mismatch");
    guard("assessment_jobs", "UPDATE OF id, assessment_id",
      "EXISTS (SELECT 1 FROM assessments WHERE current_job_id=OLD.id AND (NEW.id IS NOT OLD.id OR id<>NEW.assessment_id))",
      "assessment_job_mismatch");
    guard("assessment_jobs", "DELETE",
      "EXISTS (SELECT 1 FROM assessments WHERE current_job_id=OLD.id)", "assessment_job_mismatch");
  },
  // Keep the published snapshot immutable. The summary is written in the
  // same transaction as publication, including imports of completed courses.
  (db) => {
    const projection = (source) => `${source}.id,
      json_extract(${source}.course_json, '$.overview'),
      json_array_length(${source}.course_json, '$.points'),
      json_extract(${source}.course_json, '$.estimatedMinutes')`;
    db.exec(`
      CREATE TABLE course_summaries (
        version_id TEXT PRIMARY KEY REFERENCES course_versions(id) ON DELETE CASCADE,
        overview TEXT, point_count INTEGER, estimated_minutes INTEGER
      );
      INSERT INTO course_summaries SELECT ${projection("c")}
        FROM course_versions c WHERE c.course_json IS NOT NULL;
      CREATE INDEX active_topics_order ON topics(team_id, created_at DESC, id)
        WHERE deleted_at IS NULL;
    `);
    for (const action of ["INSERT", "UPDATE OF course_json"]) {
      db.exec(`CREATE TRIGGER summarize_${action.split(" ")[0]} AFTER ${action} ON course_versions
        WHEN NEW.course_json IS NOT NULL BEGIN
          INSERT INTO course_summaries VALUES (${projection("NEW")});
        END;`);
    }
  },
  (db) => db.exec(`
    CREATE TABLE assessment_retests (
      assessment_id TEXT PRIMARY KEY REFERENCES assessments(id),
      source_id TEXT NOT NULL REFERENCES assessment_reports(assessment_id),
      report_id TEXT NOT NULL,
      point_id TEXT NOT NULL,
      CHECK (assessment_id <> source_id)
    );
  `),
];

export function migrateStore({ db, transaction }) {
  const readVersion = db.prepare("PRAGMA user_version");
  if (readVersion.get().user_version === migrations.length) return;

  transaction(() => {
    // Another connection may have upgraded the database while we waited for the lock.
    const { user_version: version } = readVersion.get();
    if (version < 0 || version > migrations.length) {
      throw new Error("Unsupported SQLite schema version: " + version);
    }
    for (let index = version; index < migrations.length; index++) {
      migrations[index](db);
      db.exec("PRAGMA user_version = " + (index + 1));
    }
  });
}
