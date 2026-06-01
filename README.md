# Voting API — Practical Work 4

Практична робота 4: інтеграційні тести та TDD.

## Варіант

Варіант 5: API системи голосування.

## Реалізовано

- POST /polls — створення опитування
- GET /polls — список активних опитувань
- POST /polls/:id/vote — голосування
- GET /polls/:id/results — результати голосування
- DELETE /polls/:id — видалення опитування
- GET /polls/:id/voters — список проголосувавших
- POST /admin/close-expired — закриття прострочених опитувань

## Тести

У роботі використано:

- Jest
- Supertest
- SQLite in-memory через sql.js

Запуск тестів:

```bash
npm test