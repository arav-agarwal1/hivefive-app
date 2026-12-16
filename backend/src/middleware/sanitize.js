// Strips MongoDB operator keys from untrusted input so values such as
// { "email": { "$ne": null } } can't turn into query operators.
// Removes any key that starts with "$" or contains "." (recursively).

const MAX_DEPTH = 20;

const clean = (value, depth = 0) => {
  if (depth > MAX_DEPTH || value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) value[i] = clean(value[i], depth + 1);
    return value;
  }
  for (const key of Object.keys(value)) {
    if (key.startsWith('$') || key.includes('.')) {
      delete value[key];
    } else {
      value[key] = clean(value[key], depth + 1);
    }
  }
  return value;
};

export const sanitizeInput = (req, res, next) => {
  if (req.body && typeof req.body === 'object') clean(req.body);
  if (req.query && typeof req.query === 'object') clean(req.query);
  if (req.params && typeof req.params === 'object') clean(req.params);
  next();
};

export default sanitizeInput;
