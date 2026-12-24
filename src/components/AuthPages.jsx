import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  invokeFunction,
  isSupabaseConfigured,
  sanitizeStudentAuthError,
  schoolIdToInternalEmail,
  supabase,
} from '../lib/supabase';
import { Icon } from './Icons';

function AuthShell({ title, subtitle, children }) {
  return (
    <div className="auth-page">
      <header className="portal-topbar">
        <div className="portal-brand">
          <Icon name="cap" size={20} />
          <span>College Grade Portal</span>
        </div>
        <Link to="/professor-login" style={{ color: '#cbd5e1', fontSize: '0.84rem' }}>
          Professor Sign In
        </Link>
      </header>
      <main className="auth-container">
        <section className="card auth-card">
          {!isSupabaseConfigured && (
            <div className="alert alert-warn">
              Supabase environment variables are not configured. Set{' '}
              <code>VITE_SUPABASE_URL</code> and <code>VITE_SUPABASE_ANON_KEY</code>.
            </div>
          )}
          <h1 className="auth-title">{title}</h1>
          <p className="auth-subtitle">{subtitle}</p>
          {children}
        </section>
      </main>
    </div>
  );
}

export function StudentLoginPage({ onSessionUpdated }) {
  const [schoolId, setSchoolId] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const navigate = useNavigate();

  async function handleSubmit(e) {
    e.preventDefault();
    setError('');
    const cleanId = schoolId.trim();
    if (!cleanId || !password) {
      setError('Please enter your School ID and password.');
      return;
    }

    setLoading(true);
    try {
      const internalEmail = schoolIdToInternalEmail(cleanId);
      const { error: signInErr } = await supabase.auth.signInWithPassword({
        email: internalEmail,
        password,
      });
      if (signInErr) {
        setError(sanitizeStudentAuthError(signInErr.message));
        return;
      }

      const roleInfo = await onSessionUpdated();
      if (roleInfo?.role === 'student') {
        if (roleInfo.student?.status === 'pending_reactivation') {
          await supabase.auth.signOut();
          setError('Your account requires reactivation. Use your new activation code.');
          return;
        }
        if (roleInfo.student?.status === 'deactivated') {
          await supabase.auth.signOut();
          setError('Your account has been deactivated. Contact your professor.');
          return;
        }
        navigate('/student', { replace: true });
      } else {
        await supabase.auth.signOut();
        setError('Invalid School ID or password.');
      }
    } catch (err) {
      setError(sanitizeStudentAuthError(err.message));
    } finally {
      setLoading(false);
    }
  }

  return (
    <AuthShell
      title="Student Sign In"
      subtitle="Enter your School ID and password to view your grades."
    >
      {error && <div className="alert alert-error">{error}</div>}
      <form onSubmit={handleSubmit}>
        <div className="field">
          <label htmlFor="stu-id">School ID</label>
          <input
            id="stu-id"
            className="input"
            type="text"
            autoComplete="username"
            placeholder="e.g. 80041060"
            value={schoolId}
            onChange={(e) => setSchoolId(e.target.value)}
            required
          />
        </div>
        <div className="field">
          <label htmlFor="stu-pass">Password</label>
          <input
            id="stu-pass"
            className="input"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
          />
        </div>
        <button className="btn btn-primary" style={{ width: '100%' }} disabled={loading || !isSupabaseConfigured}>
          {loading ? 'Signing in...' : 'Sign In'}
        </button>
      </form>
      <div className="auth-links">
        <div>
          First time here? <Link to="/activate">Activate Account</Link>
        </div>
        <div>
          Forgot your password? <Link to="/reactivate">Reactivate Account with New Code</Link>
        </div>
        <div>
          Instructor? <Link to="/professor-login">Professor Sign In</Link>
        </div>
      </div>
    </AuthShell>
  );
}

export function StudentActivationPage({ mode = 'activate' }) {
  const isRecovery = mode === 'reactivate';
  const [schoolId, setSchoolId] = useState('');
  const [activationCode, setActivationCode] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  async function handleSubmit(e) {
    e.preventDefault();
    setError('');
    setSuccess('');

    if (!schoolId.trim() || !activationCode.trim()) {
      setError('School ID and activation code are required.');
      return;
    }
    if (password.length < 8) {
      setError('Password must be at least 8 characters.');
      return;
    }
    if (password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }

    setLoading(true);
    try {
      const res = await invokeFunction('student-activate', {
        mode,
        schoolId: schoolId.trim(),
        activationCode: activationCode.trim(),
        password,
      });
      setSuccess(res.message || 'Account ready. You may now sign in.');
      setActivationCode('');
      setPassword('');
      setConfirmPassword('');
    } catch (err) {
      setError(err.message || 'Activation failed.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <AuthShell
      title={isRecovery ? 'Reactivate Account' : 'Activate Student Account'}
      subtitle={
        isRecovery
          ? 'Enter your School ID, replacement activation code from your professor, and new password.'
          : 'Enter your School ID and the one-time activation code provided by your professor.'
      }
    >
      {error && <div className="alert alert-error">{error}</div>}
      {success && (
        <div className="alert alert-success">
          {success} <Link to="/login">Go to Student Sign In</Link>
        </div>
      )}
      <form onSubmit={handleSubmit}>
        <div className="field">
          <label htmlFor="act-id">School ID</label>
          <input
            id="act-id"
            className="input"
            type="text"
            placeholder="e.g. 80041060"
            value={schoolId}
            onChange={(e) => setSchoolId(e.target.value)}
            required
          />
        </div>
        <div className="field">
          <label htmlFor="act-code">
            {isRecovery ? 'New Activation Code' : 'One-Time Activation Code'}
          </label>
          <input
            id="act-code"
            className="input"
            type="text"
            placeholder="e.g. A7K9P2X4"
            value={activationCode}
            onChange={(e) => setActivationCode(e.target.value.toUpperCase())}
            required
          />
        </div>
        <div className="field">
          <label htmlFor="act-pass">{isRecovery ? 'New Password' : 'Create Password'}</label>
          <input
            id="act-pass"
            className="input"
            type="password"
            minLength={8}
            placeholder="Minimum 8 characters"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
          />
        </div>
        <div className="field">
          <label htmlFor="act-confirm">Confirm Password</label>
          <input
            id="act-confirm"
            className="input"
            type="password"
            minLength={8}
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
            required
          />
        </div>
        <button className="btn btn-primary" style={{ width: '100%' }} disabled={loading || !isSupabaseConfigured}>
          {loading
            ? 'Verifying...'
            : isRecovery
              ? 'Reactivate Account'
              : 'Activate Account'}
        </button>
      </form>
      <div className="auth-links">
        <Link to="/login">Back to Student Sign In</Link>
      </div>
    </AuthShell>
  );
}

export function ProfessorLoginPage({ onSessionUpdated }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const navigate = useNavigate();

  async function handleSubmit(e) {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const { error: signInErr } = await supabase.auth.signInWithPassword({
        email: email.trim(),
        password,
      });
      if (signInErr) {
        setError('Invalid administrator email or password.');
        return;
      }
      const roleInfo = await onSessionUpdated();
      if (roleInfo?.role === 'professor') {
        navigate('/admin', { replace: true });
      } else {
        await supabase.auth.signOut();
        setError('This account is not authorized for administrator access.');
      }
    } catch (err) {
      setError(err.message || 'Sign in failed.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <AuthShell
      title="Professor Sign In"
      subtitle="Authorized administrator access for managing classes, Excel gradebooks, and activation codes."
    >
      {error && <div className="alert alert-error">{error}</div>}
      <form onSubmit={handleSubmit}>
        <div className="field">
          <label htmlFor="prof-email">Email Address</label>
          <input
            id="prof-email"
            className="input"
            type="email"
            autoComplete="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
          />
        </div>
        <div className="field">
          <label htmlFor="prof-pass">Password</label>
          <input
            id="prof-pass"
            className="input"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
          />
        </div>
        <button className="btn btn-primary" style={{ width: '100%' }} disabled={loading || !isSupabaseConfigured}>
          {loading ? 'Signing in...' : 'Sign In to Admin Dashboard'}
        </button>
      </form>
      <div className="auth-links">
        <Link to="/login">Back to Student Portal</Link>
      </div>
    </AuthShell>
  );
}
