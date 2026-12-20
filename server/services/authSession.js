import jwt from 'jsonwebtoken';

// Tokens issued before this migration have version zero and stay valid until reset.
export const sessionIsCurrent = (claims, account) => Number(claims?.session_version ?? 0) === Number(account?.session_version ?? 0);

export function googleSession(profile, secret) {
  const { password, google_subject, session_version = 0, ...user } = profile;
  const token = jwt.sign({ id: user.id, email: user.email, role: user.role, name: user.name,
    auth_method: 'google', google_subject, session_version }, secret, { expiresIn: '7d' });
  return { token, user };
}
