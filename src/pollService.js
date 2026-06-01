function countExpiredActivePolls(db, now) {
  const result = db.exec(
    `
    SELECT COUNT(*) as count
    FROM polls
    WHERE status = 'active'
    AND endsAt <= ?
    `,
    [now]
  );

  if (!result.length) {
    return 0;
  }

  return result[0].values[0][0];
}

function closePollsExpired(db) {
  const now = new Date().toISOString();

  const count = countExpiredActivePolls(db, now);

  db.run(
    `
    UPDATE polls
    SET status = 'closed'
    WHERE status = 'active'
    AND endsAt <= ?
    `,
    [now]
  );

  return count;
}

module.exports = {
  closePollsExpired
};