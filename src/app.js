const express = require('express');
const initSqlJs = require('sql.js');
const { closePollsExpired } = require('./pollService');

async function createDatabase() {
  const SQL = await initSqlJs();
  const db = new SQL.Database();

  db.run(`
    CREATE TABLE users (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'user'
    );

    CREATE TABLE polls (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      question TEXT NOT NULL,
      creatorId TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active',
      endsAt TEXT NOT NULL
    );

    CREATE TABLE options (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      pollId INTEGER NOT NULL,
      text TEXT NOT NULL
    );

    CREATE TABLE votes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      pollId INTEGER NOT NULL,
      optionId INTEGER NOT NULL,
      userId TEXT NOT NULL,
      createdAt TEXT NOT NULL,
      UNIQUE(pollId, userId)
    );
  `);

  return db;
}

function getOne(db, sql, params = []) {
  const result = db.exec(sql, params);

  if (!result.length || !result[0].values.length) {
    return null;
  }

  const columns = result[0].columns;
  const values = result[0].values[0];

  return Object.fromEntries(columns.map((column, index) => [column, values[index]]));
}

function getAll(db, sql, params = []) {
  const result = db.exec(sql, params);

  if (!result.length) {
    return [];
  }

  const columns = result[0].columns;

  return result[0].values.map((row) =>
    Object.fromEntries(columns.map((column, index) => [column, row[index]]))
  );
}

async function createApp(db) {
  if (!db) {
    db = await createDatabase();
  }

  const app = express();
  app.use(express.json());

  function getCurrentUser(req) {
    const id = req.header('x-user-id') || 'user1';
    const role = req.header('x-role') || 'user';

    db.run(
      `
      INSERT OR IGNORE INTO users (id, name, role)
      VALUES (?, ?, ?)
      `,
      [id, id, role]
    );

    return { id, role };
  }

  function getPoll(id) {
    return getOne(db, 'SELECT * FROM polls WHERE id = ?', [id]);
  }

  app.post('/polls', (req, res) => {
    const user = getCurrentUser(req);
    const { question, options, endsAt } = req.body;

    if (!question || !Array.isArray(options) || options.length < 2 || !endsAt) {
      return res.status(400).json({ error: 'question, options and endsAt are required' });
    }

    db.run(
      `
      INSERT INTO polls (question, creatorId, endsAt)
      VALUES (?, ?, ?)
      `,
      [question, user.id, endsAt]
    );

    const poll = getOne(db, 'SELECT last_insert_rowid() as id');
    const pollId = poll.id;

    options.forEach((option) => {
      db.run('INSERT INTO options (pollId, text) VALUES (?, ?)', [pollId, option]);
    });

    return res.status(201).json({
      id: pollId,
      question,
      options,
      status: 'active',
      endsAt
    });
  });

  app.get('/polls', (req, res) => {
    const now = new Date().toISOString();

    const polls = getAll(
      db,
      `
      SELECT * FROM polls
      WHERE status = 'active'
      AND endsAt > ?
      ORDER BY id DESC
      `,
      [now]
    );

    return res.json(polls);
  });

  app.post('/polls/:id/vote', (req, res) => {
    const user = getCurrentUser(req);
    const pollId = Number(req.params.id);
    const { optionId } = req.body;

    const poll = getPoll(pollId);

    if (!poll) {
      return res.status(404).json({ error: 'Poll not found' });
    }

    if (poll.status !== 'active' || poll.endsAt <= new Date().toISOString()) {
      return res.status(400).json({ error: 'Poll is closed' });
    }

    const option = getOne(
      db,
      'SELECT * FROM options WHERE id = ? AND pollId = ?',
      [optionId, pollId]
    );

    if (!option) {
      return res.status(400).json({ error: 'Invalid option' });
    }

    try {
      db.run(
        `
        INSERT INTO votes (pollId, optionId, userId, createdAt)
        VALUES (?, ?, ?, ?)
        `,
        [pollId, optionId, user.id, new Date().toISOString()]
      );

      return res.status(201).json({ message: 'Vote accepted' });
    } catch (error) {
      return res.status(409).json({ error: 'User already voted' });
    }
  });

  app.get('/polls/:id/results', (req, res) => {
    const user = getCurrentUser(req);
    const pollId = Number(req.params.id);
    const poll = getPoll(pollId);

    if (!poll) {
      return res.status(404).json({ error: 'Poll not found' });
    }

    if (poll.status === 'active' && user.role !== 'admin') {
      return res.status(403).json({ error: 'Results are hidden until poll is closed' });
    }

    const results = getAll(
      db,
      `
      SELECT options.id, options.text, COUNT(votes.id) as votes
      FROM options
      LEFT JOIN votes ON votes.optionId = options.id
      WHERE options.pollId = ?
      GROUP BY options.id
      ORDER BY options.id
      `,
      [pollId]
    );

    return res.json({
      pollId,
      question: poll.question,
      status: poll.status,
      results
    });
  });

  app.delete('/polls/:id', (req, res) => {
    const user = getCurrentUser(req);
    const pollId = Number(req.params.id);
    const poll = getPoll(pollId);

    if (!poll) {
      return res.status(404).json({ error: 'Poll not found' });
    }

    if (poll.creatorId !== user.id) {
      return res.status(403).json({ error: 'Only creator can delete poll' });
    }

    const voteCount = getOne(
      db,
      'SELECT COUNT(*) as count FROM votes WHERE pollId = ?',
      [pollId]
    ).count;

    if (voteCount > 0) {
      return res.status(400).json({ error: 'Poll cannot be deleted after first vote' });
    }

    db.run('DELETE FROM polls WHERE id = ?', [pollId]);

    return res.json({ message: 'Poll deleted' });
  });

  app.get('/polls/:id/voters', (req, res) => {
    const user = getCurrentUser(req);
    const pollId = Number(req.params.id);

    if (user.role !== 'admin') {
      return res.status(403).json({ error: 'Only admin can see voters' });
    }

    const voters = getAll(
      db,
      `
      SELECT users.id, users.name
      FROM votes
      JOIN users ON users.id = votes.userId
      WHERE votes.pollId = ?
      ORDER BY users.id
      `,
      [pollId]
    );

    return res.json(voters);
  });

  app.post('/admin/close-expired', (req, res) => {
    const user = getCurrentUser(req);

    if (user.role !== 'admin') {
      return res.status(403).json({ error: 'Only admin can close expired polls' });
    }

    const closed = closePollsExpired(db);

    return res.json({ closed });
  });

  return { app, db };
}

if (require.main === module) {
  createApp().then(({ app }) => {
    app.listen(3000, () => {
      console.log('Voting API started on http://localhost:3000');
    });
  });
}

module.exports = {
  createApp,
  createDatabase,
  getOne,
  getAll
};