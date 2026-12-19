const clone = value => value === undefined ? undefined : structuredClone(value);
const isPlainObject = value => value !== null && typeof value === "object" && !Array.isArray(value) && !(value instanceof Date);
const same = (left, right) => {
  if (left instanceof Date || right instanceof Date) return new Date(left).getTime() === new Date(right).getTime();
  try { return JSON.stringify(left) === JSON.stringify(right); } catch { return left === right; }
};

function valuesAtPath(document, path) {
  const parts = String(path).split(".");
  function walk(value, index) {
    if (index >= parts.length) return [value];
    if (Array.isArray(value)) return value.flatMap(entry => walk(entry, index));
    if (value == null || !Object.prototype.hasOwnProperty.call(value, parts[index])) return [undefined];
    return walk(value[parts[index]], index + 1);
  }
  return walk(document, 0);
}

function pathExists(document, path) {
  const parts = String(path).split(".");
  function walk(value, index) {
    if (index >= parts.length) return true;
    if (Array.isArray(value)) return value.some(entry => walk(entry, index));
    return value != null && Object.prototype.hasOwnProperty.call(value, parts[index]) && walk(value[parts[index]], index + 1);
  }
  return walk(document, 0);
}

function scalarValues(values) {
  return values.flatMap(value => Array.isArray(value) ? value : [value]);
}

function conditionMatches(values, condition, exists) {
  if (condition instanceof RegExp) return scalarValues(values).some(value => typeof value === "string" && condition.test(value));
  if (isPlainObject(condition) && Object.keys(condition).some(key => key.startsWith("$"))) {
    return Object.entries(condition).every(([operator, expected]) => {
      const candidates = scalarValues(values);
      if (operator === "$exists") return Boolean(expected) === exists;
      if (operator === "$eq") return candidates.some(value => same(value, expected));
      if (operator === "$ne") return !candidates.some(value => same(value, expected));
      if (operator === "$in") return candidates.some(value => expected.some(candidate => same(value, candidate)));
      if (operator === "$nin") return !candidates.some(value => expected.some(candidate => same(value, candidate)));
      if (operator === "$gt") return candidates.some(value => value > expected);
      if (operator === "$gte") return candidates.some(value => value >= expected);
      if (operator === "$lt") return candidates.some(value => value < expected);
      if (operator === "$lte") return candidates.some(value => value <= expected);
      if (operator === "$type") return candidates.some(value => expected === "string" ? typeof value === "string" : expected === "number" ? typeof value === "number" : expected === "date" ? value instanceof Date : false);
      if (operator === "$elemMatch") return values.some(value => Array.isArray(value) && value.some(entry => matches(entry, expected)));
      if (operator === "$not") return !conditionMatches(values, expected, exists);
      return false;
    });
  }
  if (Array.isArray(condition)) return values.some(value => same(value, condition));
  if (isPlainObject(condition)) return values.some(value => same(value, condition));
  return scalarValues(values).some(value => same(value, condition));
}

function matches(document, filter = {}) {
  return Object.entries(filter || {}).every(([field, condition]) => {
    if (field === "$or") return condition.some(clause => matches(document, clause));
    if (field === "$and") return condition.every(clause => matches(document, clause));
    if (field === "$nor") return !condition.some(clause => matches(document, clause));
    const values = valuesAtPath(document, field);
    return conditionMatches(values, condition, pathExists(document, field));
  });
}

function projectionOf(document, projection) {
  if (!projection) return clone(document);
  const entries = Object.entries(projection);
  const inclusion = entries.some(([, include]) => include === 1 || include === true);
  if (inclusion) {
    const result = {};
    for (const [path, include] of entries) if ((include === 1 || include === true) && path in document) result[path] = clone(document[path]);
    if (document._id !== undefined && projection._id !== 0) result._id = clone(document._id);
    return result;
  }
  const result = clone(document);
  for (const [path, include] of entries) if (include === 0 || include === false) unsetPath(result, path);
  return result;
}

function positionalIndex(document, field, filter) {
  const array = document[field];
  let elemMatch = filter?.[field]?.$elemMatch;
  if (!elemMatch) {
    elemMatch = Object.fromEntries(Object.entries(filter || {})
      .filter(([key]) => key.startsWith(field + "."))
      .map(([key, value]) => [key.slice(field.length + 1), value]));
  }
  if (!Array.isArray(array) || !Object.keys(elemMatch).length) return -1;
  return array.findIndex(entry => matches(entry, elemMatch));
}

function resolvePath(document, path, filter) {
  const parts = String(path).split(".");
  const resolved = [];
  let prefix = "";
  for (const part of parts) {
    if (part === "$" ) {
      const index = positionalIndex(document, prefix, filter);
      if (index < 0) return null;
      resolved.push(String(index));
      prefix = prefix ? `${prefix}.${index}` : String(index);
    } else {
      resolved.push(part);
      prefix = prefix ? `${prefix}.${part}` : part;
    }
  }
  return resolved;
}

function setPath(document, path, value, filter) {
  const parts = resolvePath(document, path, filter);
  if (!parts) return false;
  let target = document;
  for (const part of parts.slice(0, -1)) {
    if (target[part] == null || typeof target[part] !== "object") target[part] = /^\d+$/.test(part) ? [] : {};
    target = target[part];
  }
  target[parts.at(-1)] = clone(value);
  return true;
}

function getPath(document, path, filter) {
  const parts = resolvePath(document, path, filter);
  if (!parts) return undefined;
  return parts.reduce((value, part) => value?.[part], document);
}

function unsetPath(document, path, filter) {
  const parts = resolvePath(document, path, filter);
  if (!parts) return false;
  let target = document;
  for (const part of parts.slice(0, -1)) target = target?.[part];
  if (target) delete target[parts.at(-1)];
  return true;
}

function applyUpdate(document, update, filter, inserting = false) {
  for (const [path, value] of Object.entries(update.$set || {})) setPath(document, path, value, filter);
  if (inserting) for (const [path, value] of Object.entries(update.$setOnInsert || {})) setPath(document, path, value, filter);
  for (const [path, value] of Object.entries(update.$inc || {})) {
    const current = Number(getPath(document, path, filter) || 0);
    setPath(document, path, current + Number(value), filter);
  }
  for (const [path, value] of Object.entries(update.$addToSet || {})) {
    const current = getPath(document, path, filter);
    const array = Array.isArray(current) ? current : [];
    const values = value && isPlainObject(value) && Array.isArray(value.$each) ? value.$each : [value];
    for (const entry of values) if (!array.some(existing => same(existing, entry))) array.push(clone(entry));
    setPath(document, path, array, filter);
  }
  for (const [path, value] of Object.entries(update.$push || {})) {
    const current = getPath(document, path, filter);
    const array = Array.isArray(current) ? current : [];
    if (value && isPlainObject(value) && Array.isArray(value.$each)) array.push(...clone(value.$each));
    else array.push(clone(value));
    setPath(document, path, array, filter);
  }
  for (const [path, value] of Object.entries(update.$pull || {})) {
    const current = getPath(document, path, filter);
    if (!Array.isArray(current)) continue;
    setPath(document, path, current.filter(entry => !matches(entry, value)), filter);
  }
  for (const path of Object.keys(update.$unset || {})) unsetPath(document, path, filter);
}

function insertBase(filter = {}) {
  const result = {};
  for (const [field, value] of Object.entries(filter)) {
    if (field.startsWith("$")) continue;
    if (isPlainObject(value) && Object.keys(value).some(key => key.startsWith("$"))) continue;
    setPath(result, field, value);
  }
  return result;
}

export function createMemoryDatabase(seed = {}) {
  const state = seed;
  const collectionCache = new Map();
  const collection = name => {
    if (!Array.isArray(state[name])) state[name] = [];
    if (collectionCache.has(name)) return collectionCache.get(name);
    const documents = state[name];
    const collectionApi = {
      find(filter = {}, options = {}) {
        let rows = documents.filter(document => matches(document, filter));
        let projection = options?.projection;
        const cursor = {
          sort(spec = {}) {
            const sortFields = Object.entries(spec);
            rows = [...rows].sort((left, right) => {
              for (const [field, direction] of sortFields) {
                const a = valuesAtPath(left, field)[0], b = valuesAtPath(right, field)[0];
                if (same(a, b)) continue;
                if (a == null) return -1 * direction;
                if (b == null) return 1 * direction;
                return (a < b ? -1 : 1) * direction;
              }
              return 0;
            });
            return cursor;
          },
          limit(value) { rows = rows.slice(0, Math.max(0, Number(value) || 0)); return cursor; },
          project(value) { projection = value; return cursor; },
          async toArray() { return rows.map(row => projectionOf(row, projection)); }
        };
        return cursor;
      },
      async findOne(filter = {}, options = {}) {
        const row = documents.find(document => matches(document, filter));
        return row ? projectionOf(row, options?.projection) : null;
      },
      async insertOne(document) {
        const duplicate = documents.some(existing =>
          (document._id !== undefined && existing._id !== undefined && same(existing._id, document._id)) ||
          (name === "orders" && typeof document.clientOrderId === "string" && existing.storeId === document.storeId && existing.clientOrderId === document.clientOrderId) ||
          (name === "whatsapp_webhook_events" && document.eventKey && existing.eventKey === document.eventKey)
        );
        if (duplicate) throw Object.assign(new Error("duplicate key"), { code: 11000 });
        documents.push(clone(document));
        return { acknowledged: true, insertedId: document._id ?? document.id ?? documents.length - 1 };
      },
      async updateOne(filter, update, options = {}) {
        let row = documents.find(document => matches(document, filter));
        if (!row && options.upsert) {
          row = insertBase(filter);
          applyUpdate(row, update, filter, true);
          if (row._id !== undefined && documents.some(document => same(document._id, row._id))) throw Object.assign(new Error("duplicate key"), { code: 11000 });
          documents.push(row);
          return { acknowledged: true, matchedCount: 0, modifiedCount: 0, upsertedCount: 1, upsertedId: row._id };
        }
        if (!row) return { acknowledged: true, matchedCount: 0, modifiedCount: 0 };
        applyUpdate(row, update, filter);
        return { acknowledged: true, matchedCount: 1, modifiedCount: 1 };
      },
      async updateMany(filter, update) {
        const rows = documents.filter(document => matches(document, filter));
        for (const row of rows) applyUpdate(row, update, filter);
        return { acknowledged: true, matchedCount: rows.length, modifiedCount: rows.length };
      },
      async deleteOne(filter) {
        const index = documents.findIndex(document => matches(document, filter));
        if (index < 0) return { acknowledged: true, deletedCount: 0 };
        documents.splice(index, 1);
        return { acknowledged: true, deletedCount: 1 };
      },
      async deleteMany(filter) {
        const before = documents.length;
        const remaining = documents.filter(document => !matches(document, filter));
        documents.splice(0, documents.length, ...remaining);
        return { acknowledged: true, deletedCount: before - documents.length };
      },
      async countDocuments(filter = {}) { return documents.filter(document => matches(document, filter)).length; },
      async createIndex() { return "memory-index"; }
    };
    collectionCache.set(name, collectionApi);
    return collectionApi;
  };
  return { state, collection };
}
