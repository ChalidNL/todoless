/// <reference path="../pb_data/types.d.ts" />

migrate(
  (app) => {
    const tasks = app.findCollectionByNameOrId('tasks');
    const status = tasks.fields.getByName('status');
    if (!status) return;
    const current = Array.isArray(status.values) ? status.values : [];
    if (current.includes('in_progress')) return;

    const next = [];
    for (const value of current) {
      if (value === 'done') next.push('in_progress');
      next.push(value);
    }
    if (!next.includes('in_progress')) next.push('in_progress');
    status.values = next;
    app.save(tasks);
  },
  (app) => {
    const tasks = app.findCollectionByNameOrId('tasks');
    // in_progress is not a valid value once the field is rolled back. Move
    // every task in that state back to todo before removing it from the enum.
    while (true) {
      const records = app.findRecordsByFilter('tasks', 'status = "in_progress"', '', 500, 0);
      if (records.length === 0) break;
      for (const record of records) {
        record.set('status', 'todo');
        app.save(record);
      }
    }

    const status = tasks.fields.getByName('status');
    if (!status) return;
    const current = Array.isArray(status.values) ? status.values : [];
    if (!current.includes('in_progress')) return;
    status.values = current.filter((value) => value !== 'in_progress');
    app.save(tasks);
  }
);
