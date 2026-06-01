const request = require('supertest');
const { createApp } = require('../src/app');
const { closePollsExpired } = require('../src/pollService');

function futureDate() {
  return new Date(Date.now() + 60 * 60 * 1000).toISOString();
}

function pastDate() {
  return new Date(Date.now() - 60 * 60 * 1000).toISOString();
}

function getOptionId(db, pollId) {
  const result = db.exec(
    'SELECT id FROM options WHERE pollId = ? LIMIT 1',
    [pollId]
  );

  return result[0].values[0][0];
}

async function createPoll(api, userId = 'user1') {
  return api
    .post('/polls')
    .set('x-user-id', userId)
    .send({
      question: 'Який варіант кращий?',
      options: ['Варіант A', 'Варіант B'],
      endsAt: futureDate()
    });
}

describe('Voting API integration tests', () => {
  let app;
  let db;
  let api;

  beforeEach(async () => {
    const created = await createApp();
    app = created.app;
    db = created.db;
    api = request(app);
  });

  test('POST /polls creates a poll', async () => {
    const res = await createPoll(api);

    expect(res.status).toBe(201);
    expect(res.body.question).toBe('Який варіант кращий?');
    expect(res.body.options).toHaveLength(2);
  });

  test('POST /polls returns 400 when data is invalid', async () => {
    const res = await api.post('/polls').send({
      question: 'Неправильне опитування'
    });

    expect(res.status).toBe(400);
  });

  test('GET /polls returns active polls', async () => {
    await createPoll(api);

    const res = await api.get('/polls');

    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
  });

  test('GET /polls does not return expired polls after closing them', async () => {
    await api.post('/polls').send({
      question: 'Старе опитування',
      options: ['Так', 'Ні'],
      endsAt: pastDate()
    });

    closePollsExpired(db);

    const res = await api.get('/polls');

    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(0);
  });

  test('POST /polls/:id/vote allows user to vote', async () => {
    const poll = await createPoll(api);
    const optionId = getOptionId(db, poll.body.id);

    const res = await api
      .post(`/polls/${poll.body.id}/vote`)
      .set('x-user-id', 'user2')
      .send({ optionId });

    expect(res.status).toBe(201);
    expect(res.body.message).toBe('Vote accepted');
  });

  test('POST /polls/:id/vote prevents duplicate voting', async () => {
    const poll = await createPoll(api);
    const optionId = getOptionId(db, poll.body.id);

    await api
      .post(`/polls/${poll.body.id}/vote`)
      .set('x-user-id', 'user2')
      .send({ optionId });

    const res = await api
      .post(`/polls/${poll.body.id}/vote`)
      .set('x-user-id', 'user2')
      .send({ optionId });

    expect(res.status).toBe(409);
  });

  test('POST /polls/:id/vote returns 400 for invalid option', async () => {
    const poll = await createPoll(api);

    const res = await api
      .post(`/polls/${poll.body.id}/vote`)
      .set('x-user-id', 'user2')
      .send({ optionId: 999 });

    expect(res.status).toBe(400);
  });

  test('POST /polls/:id/vote returns 400 for expired poll', async () => {
    const poll = await api.post('/polls').send({
      question: 'Закрите опитування',
      options: ['Так', 'Ні'],
      endsAt: pastDate()
    });

    closePollsExpired(db);

    const optionId = getOptionId(db, poll.body.id);

    const res = await api
      .post(`/polls/${poll.body.id}/vote`)
      .set('x-user-id', 'user2')
      .send({ optionId });

    expect(res.status).toBe(400);
  });

  test('GET /polls/:id/results is forbidden for usual user while poll is active', async () => {
    const poll = await createPoll(api);

    const res = await api
      .get(`/polls/${poll.body.id}/results`)
      .set('x-user-id', 'user2');

    expect(res.status).toBe(403);
  });

  test('GET /polls/:id/results is allowed for admin while poll is active', async () => {
    const poll = await createPoll(api);

    const res = await api
      .get(`/polls/${poll.body.id}/results`)
      .set('x-user-id', 'admin1')
      .set('x-role', 'admin');

    expect(res.status).toBe(200);
    expect(res.body.results).toHaveLength(2);
  });

  test('GET /polls/:id/results is allowed when poll is closed', async () => {
    const poll = await api.post('/polls').send({
      question: 'Старе опитування',
      options: ['Так', 'Ні'],
      endsAt: pastDate()
    });

    closePollsExpired(db);

    const res = await api.get(`/polls/${poll.body.id}/results`);

    expect(res.status).toBe(200);
    expect(res.body.status).toBe('closed');
  });

  test('DELETE /polls/:id allows creator to delete poll before votes', async () => {
    const poll = await createPoll(api, 'creator1');

    const res = await api
      .delete(`/polls/${poll.body.id}`)
      .set('x-user-id', 'creator1');

    expect(res.status).toBe(200);
    expect(res.body.message).toBe('Poll deleted');
  });

  test('DELETE /polls/:id forbids non-creator to delete poll', async () => {
    const poll = await createPoll(api, 'creator1');

    const res = await api
      .delete(`/polls/${poll.body.id}`)
      .set('x-user-id', 'otherUser');

    expect(res.status).toBe(403);
  });

  test('DELETE /polls/:id forbids deletion after first vote', async () => {
    const poll = await createPoll(api, 'creator1');
    const optionId = getOptionId(db, poll.body.id);

    await api
      .post(`/polls/${poll.body.id}/vote`)
      .set('x-user-id', 'user2')
      .send({ optionId });

    const res = await api
      .delete(`/polls/${poll.body.id}`)
      .set('x-user-id', 'creator1');

    expect(res.status).toBe(400);
  });

  test('GET /polls/:id/voters allows admin to see voters', async () => {
    const poll = await createPoll(api);
    const optionId = getOptionId(db, poll.body.id);

    await api
      .post(`/polls/${poll.body.id}/vote`)
      .set('x-user-id', 'user2')
      .send({ optionId });

    const res = await api
      .get(`/polls/${poll.body.id}/voters`)
      .set('x-user-id', 'admin1')
      .set('x-role', 'admin');

    expect(res.status).toBe(200);
    expect(res.body[0].id).toBe('user2');
  });

  test('GET /polls/:id/voters forbids usual user', async () => {
    const poll = await createPoll(api);

    const res = await api
      .get(`/polls/${poll.body.id}/voters`)
      .set('x-user-id', 'user2');

    expect(res.status).toBe(403);
  });

  test('POST /admin/close-expired closes expired polls for admin', async () => {
    await api.post('/polls').send({
      question: 'Прострочене опитування',
      options: ['Так', 'Ні'],
      endsAt: pastDate()
    });

    const res = await api
      .post('/admin/close-expired')
      .set('x-user-id', 'admin1')
      .set('x-role', 'admin');

    expect(res.status).toBe(200);
    expect(res.body.closed).toBe(1);
  });

  test('POST /admin/close-expired forbids usual user', async () => {
    const res = await api
      .post('/admin/close-expired')
      .set('x-user-id', 'user2');

    expect(res.status).toBe(403);
  });

  test('closePollsExpired closes only expired polls', () => {
    db.run(
      'INSERT INTO users (id, name, role) VALUES (?, ?, ?)',
      ['user1', 'user1', 'user']
    );

    db.run(
      'INSERT INTO polls (question, creatorId, endsAt) VALUES (?, ?, ?)',
      ['Expired poll', 'user1', pastDate()]
    );

    db.run(
      'INSERT INTO polls (question, creatorId, endsAt) VALUES (?, ?, ?)',
      ['Future poll', 'user1', futureDate()]
    );

    const closed = closePollsExpired(db);

    const closedResult = db.exec("SELECT * FROM polls WHERE status = 'closed'");
    const activeResult = db.exec("SELECT * FROM polls WHERE status = 'active'");

    const closedPolls = closedResult.length ? closedResult[0].values : [];
    const activePolls = activeResult.length ? activeResult[0].values : [];

    expect(closed).toBe(1);
    expect(closedPolls).toHaveLength(1);
    expect(activePolls).toHaveLength(1);
  });
});