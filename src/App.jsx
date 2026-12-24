import { Suspense, lazy, useCallback, useEffect, useState } from 'react';
import { HashRouter, Navigate, Route, Routes } from 'react-router-dom';
import {
  ProfessorLoginPage,
  StudentActivationPage,
  StudentLoginPage,
} from './components/AuthPages';
import { StudentDashboard } from './components/StudentDashboard';
import { isSupabaseConfigured, supabase } from './lib/supabase';

const AdminLayout = lazy(() =>
  import('./components/AdminLayout').then((m) => ({ default: m.AdminLayout }))
);
const AdminDashboard = lazy(() =>
  import('./components/AdminDashboard').then((m) => ({ default: m.AdminDashboard }))
);
const AdminSettingsPage = lazy(() =>
  import('./components/AdminDashboard').then((m) => ({ default: m.AdminSettingsPage }))
);
const ClassWorkspace = lazy(() =>
  import('./components/ClassWorkspace').then((m) => ({ default: m.ClassWorkspace }))
);

export default function App() {
  const [initializing, setInitializing] = useState(true);
  const [session, setSession] = useState(null);
  const [roleInfo, setRoleInfo] = useState(null);
  const [classes, setClasses] = useState([]);

  const refreshClasses = useCallback(async () => {
    if (!supabase) return;
    const { data } = await supabase
      .from('classes')
      .select('*')
      .order('name', { ascending: true });
    setClasses(data || []);
  }, []);

  const syncSession = useCallback(async () => {
    if (!supabase) {
      setInitializing(false);
      return null;
    }
    try {
      const {
        data: { session: currentSession },
      } = await supabase.auth.getSession();

      setSession(currentSession);
      if (!currentSession) {
        setRoleInfo(null);
        setClasses([]);
        return null;
      }

      const { data: info, error } = await supabase.rpc('get_my_role');
      if (error || !info || info.role === 'unauthorized' || info.role === 'anonymous') {
        await supabase.auth.signOut();
        setSession(null);
        setRoleInfo(null);
        return null;
      }

      if (info.role === 'student' && info.student?.status !== 'active') {
        await supabase.auth.signOut();
        setSession(null);
        setRoleInfo(null);
        return null;
      }

      setRoleInfo(info);
      if (info.role === 'professor') {
        await refreshClasses();
      }
      return info;
    } catch {
      setSession(null);
      setRoleInfo(null);
      return null;
    } finally {
      setInitializing(false);
    }
  }, [refreshClasses]);

  useEffect(() => {
    syncSession();
    if (!isSupabaseConfigured || !supabase) return;

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event) => {
      if (event === 'SIGNED_OUT') {
        setSession(null);
        setRoleInfo(null);
        setClasses([]);
      } else if (event === 'TOKEN_REFRESHED') {
        supabase.auth.getSession().then(({ data }) => setSession(data.session));
      }
    });

    return () => subscription.unsubscribe();
  }, [syncSession]);

  async function handleLogout() {
    if (supabase) {
      await supabase.auth.signOut();
    }
    setSession(null);
    setRoleInfo(null);
    setClasses([]);
  }

  if (initializing) {
    return (
      <div style={{ padding: 40, textAlign: 'center', color: 'var(--text-muted)' }}>
        Loading College Grade Portal...
      </div>
    );
  }

  const isProfessor = Boolean(session && roleInfo?.role === 'professor');
  const isStudent = Boolean(session && roleInfo?.role === 'student');

  return (
    <HashRouter>
      <Suspense
        fallback={
          <div style={{ padding: 40, textAlign: 'center', color: 'var(--text-muted)' }}>
            Loading...
          </div>
        }
      >
        <Routes>
        <Route
          path="/login"
          element={
            isProfessor ? (
              <Navigate to="/admin" replace />
            ) : isStudent ? (
              <Navigate to="/student" replace />
            ) : (
              <StudentLoginPage onSessionUpdated={syncSession} />
            )
          }
        />
        <Route
          path="/activate"
          element={
            isStudent ? (
              <Navigate to="/student" replace />
            ) : (
              <StudentActivationPage mode="activate" />
            )
          }
        />
        <Route
          path="/reactivate"
          element={
            isStudent ? (
              <Navigate to="/student" replace />
            ) : (
              <StudentActivationPage mode="reactivate" />
            )
          }
        />
        <Route
          path="/professor-login"
          element={
            isProfessor ? (
              <Navigate to="/admin" replace />
            ) : (
              <ProfessorLoginPage onSessionUpdated={syncSession} />
            )
          }
        />

        <Route
          path="/student"
          element={
            isStudent ? (
              <StudentDashboard
                studentProfile={roleInfo.student}
                onLogout={handleLogout}
              />
            ) : (
              <Navigate to="/login" replace />
            )
          }
        />

        <Route
          path="/admin"
          element={
            isProfessor ? (
              <AdminLayout
                classes={classes}
                refreshClasses={refreshClasses}
                onLogout={handleLogout}
              />
            ) : (
              <Navigate to="/professor-login" replace />
            )
          }
        >
          <Route index element={<AdminDashboard classes={classes} />} />
          <Route
            path="class/:classId"
            element={
              <ClassWorkspace
                classes={classes}
                refreshClasses={refreshClasses}
                session={session}
              />
            }
          />
          <Route
            path="settings"
            element={
              <AdminSettingsPage
                classes={classes}
                refreshClasses={refreshClasses}
                session={session}
              />
            }
          />
        </Route>

        <Route
          path="*"
          element={
            <Navigate
              to={isProfessor ? '/admin' : isStudent ? '/student' : '/login'}
              replace
            />
          }
        />
        </Routes>
      </Suspense>
    </HashRouter>
  );
}
