const AUTH_COOKIE_OPTIONS = {
  httpOnly: true,
  secure: process.env.NODE_ENV === 'production',
  sameSite: 'strict',
};

const setAuthCookie = (res, token) => {
  res.cookie('token', token, { ...AUTH_COOKIE_OPTIONS, maxAge: 7 * 24 * 60 * 60 * 1000 });
};

// Must use the same options as setAuthCookie, or the browser keeps the cookie
const clearAuthCookie = (res) => {
  res.clearCookie('token', AUTH_COOKIE_OPTIONS);
};

module.exports = { setAuthCookie, clearAuthCookie };
