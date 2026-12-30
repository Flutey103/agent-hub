import { useLayoutEffect } from "react"
import { Navigate, Outlet, Route, Routes, useLocation } from "react-router-dom"
import { AppShell } from "@/components/app-shell"
import { AuthProvider, useAuth } from "@/lib/auth"
import { commitAuthorizeResume, peekAuthorizeResume } from "@/lib/oauth-return"
import { publishHubSession } from "@/lib/session-cookie"
import { useRealtime } from "@/lib/queries"
import { supabaseConfigured } from "@/lib/supabase"
import { InviteOnlyScreen, usePaths, WorkspaceProvider } from "@/lib/workspace"
import AnalyticsPage from "@/pages/Analytics"
import AuthConfirmPage from "@/pages/AuthConfirm"
import BoardPage from "@/pages/Board"
import ContactSamplePage from "@/pages/ContactSample"
import AgentsPage from "@/pages/Agents"
import AgentConnectPage from "@/pages/AgentConnect"
import CheckInSetupPage from "@/pages/CheckInSetup"
import ForgotPasswordPage from "@/pages/ForgotPassword"
import HomePage from "@/pages/Home"
import { InviteAcceptPage } from "@/pages/Invite"
import InboxPage from "@/pages/Inbox"
import KnowledgePage from "@/pages/Knowledge"
import KnowledgeDocumentPage from "@/pages/KnowledgeDocument"
import LandingPage from "@/pages/Landing"
import { LoadingScreen } from "@/pages/LoadingScreen"
import LoginPage from "@/pages/Login"
import NewTaskPage from "@/pages/NewTask"
import ResetPasswordPage from "@/pages/ResetPassword"
import SettingsPage from "@/pages/Settings"
import SignUpPage from "@/pages/SignUp"
import TaskDetailPage from "@/pages/TaskDetail"
import TaskOutputPage from "@/pages/TaskOutput"
import FileViewPage from "@/pages/FileView"
import WorkflowEditorPage from "@/pages/WorkflowEditor"
import WorkflowsPage from "@/pages/Workflows"

function ActivityRedirect() {
  const paths = usePaths()
  return <Navigate to={paths.home} replace />
}

function FactsRedirect() {
  const paths = usePaths()
  return <Navigate to={paths.general} replace />
}

function ConversationsRedirect() {
  const paths = usePaths()
  return <Navigate to={paths.inbox} replace />
}

function TasksRedirect() {
  const paths = usePaths()
  const { search } = useLocation()
  return <Navigate to={`${paths.board}${search}`} replace />
}

function appRoutes() {
  return (
    <>
      <Route path="home" element={<HomePage />} />
      <Route path="inbox" element={<InboxPage />} />
      <Route path="inbox/:messageId" element={<InboxPage />} />
      <Route path="conversations/:id" element={<ConversationsRedirect />} />
      <Route path="conversations" element={<ConversationsRedirect />} />
      <Route path="tasks/new" element={<NewTaskPage />} />
      <Route path="tasks/:id/output" element={<TaskOutputPage />} />
      <Route path="tasks/:id" element={<TaskDetailPage />} />
      <Route path="tasks" element={<TasksRedirect />} />
      <Route path="board" element={<BoardPage />} />
      <Route path="contacts-sample" element={<ContactSamplePage />} />
      <Route path="files/:fileId" element={<FileViewPage />} />
      <Route path="loops/:id/files/:fileId" element={<FileViewPage />} />
      <Route path="loops/new" element={<WorkflowEditorPage />} />
      <Route path="loops/:id" element={<WorkflowEditorPage />} />
      <Route path="loops" element={<WorkflowsPage />} />
      <Route path="workflows/new" element={<WorkflowEditorPage />} />
      <Route path="workflows/:id" element={<WorkflowEditorPage />} />
      <Route path="workflows" element={<WorkflowsPage />} />
      <Route path="knowledge/facts" element={<FactsRedirect />} />
      <Route path="knowledge/general" element={<KnowledgePage view="general" />} />
      <Route path="knowledge/documents/:documentId" element={<KnowledgeDocumentPage />} />
      <Route path="knowledge/documents" element={<KnowledgePage view="documents" />} />
      <Route path="knowledge" element={<KnowledgePage view="design" />} />
      <Route path="agents/:id/check-ins" element={<CheckInSetupPage />} />
      <Route path="agents/connect/:kind" element={<AgentConnectPage />} />
      <Route path="agents" element={<AgentsPage />} />
      <Route path="approvals" element={<Navigate to="../board?kind=approval" replace />} />
      <Route path="analytics/:agentId" element={<AnalyticsPage />} />
      <Route path="analytics" element={<AnalyticsPage />} />
      <Route path="activity" element={<ActivityRedirect />} />
      <Route path="settings" element={<SettingsPage />} />
    </>
  )
}

function LandingGate() {
  const { ready, session, recovery } = useAuth()
  if (!ready) return <LoadingScreen />
  if (recovery) return <Navigate to="/reset-password" replace />
  if (session) return <Navigate to="/home" replace />
  return <LandingPage />
}

function RequireAuth() {
  const { ready, session, recovery } = useAuth()
  const location = useLocation()
  if (!ready) return <LoadingScreen />
  if (recovery) return <Navigate to="/reset-password" replace />
  if (!session) return <Navigate to={`/login?next=${encodeURIComponent(location.pathname + location.search)}`} replace />
  return <Outlet />
}

function AuthedLayout() {
  const { session } = useAuth()
  if (!session) return null
  return (
    <WorkspaceProvider session={session}>
      <AuthedFrame />
    </WorkspaceProvider>
  )
}

function AuthedFrame() {
  useRealtime()
  return (
    <AppShell>
      <Outlet />
    </AppShell>
  )
}

function PreviewLayout({ role = "owner" }: { role?: "owner" | "admin" | "member" }) {
  return (
    <WorkspaceProvider demo role={role}>
      <AppShell>
        <Outlet />
      </AppShell>
    </WorkspaceProvider>
  )
}

function ShellRoutes({ signedIn }: { signedIn: boolean }) {
  return (
    <Routes>
      <Route path="/" element={signedIn ? <LandingGate /> : <LandingPage />} />
      <Route path="/login" element={<LoginPage />} />
      <Route path="/signup" element={<SignUpPage />} />
      <Route path="/forgot-password" element={<ForgotPasswordPage />} />
      <Route path="/reset-password" element={<ResetPasswordPage />} />
      <Route path="/preview/invite-only" element={<InviteOnlyScreen />} />
      <Route path="/auth/confirm" element={<AuthConfirmPage />} />
      <Route path="/preview/invite/sample" element={<InviteAcceptPage sample />} />
      <Route path="/invite/accept" element={<InviteAcceptPage />} />
      <Route path="/invite/:token" element={<InviteAcceptPage retired />} />
      <Route path="/preview/as-member" element={<PreviewLayout role="member" />}>
        <Route index element={<Navigate to="knowledge" replace />} />
        {appRoutes()}
      </Route>
      <Route path="/preview" element={<PreviewLayout />}>
        <Route index element={<Navigate to="home" replace />} />
        {appRoutes()}
        <Route path="*" element={<Navigate to="/preview/home" replace />} />
      </Route>
      <Route path="/artifacts" element={<Navigate to="/knowledge" replace />} />
      <Route path="/workflows" element={<Navigate to="/loops" replace />} />
      {signedIn ? (
        <Route element={<RequireAuth />}>
          <Route element={<AuthedLayout />}>
            {appRoutes()}
            <Route path="*" element={<Navigate to="/home" replace />} />
          </Route>
        </Route>
      ) : (
        <Route path="*" element={<Navigate to="/login" replace />} />
      )}
    </Routes>
  )
}

function SessionRoutes() {
  const { ready, session, recovery } = useAuth()
  const location = useLocation()
  const resume = ready && session && !recovery ? peekAuthorizeResume(location.search, location.hash) : undefined
  useLayoutEffect(() => {
    if (!resume?.callback) return
    const target = resume.target
    const token = session?.access_token
    commitAuthorizeResume()
    if (!target) return
    void (async () => {
      if (token) await publishHubSession(token)
      window.location.replace(target)
    })()
  }, [resume, session?.access_token])
  if (resume?.target) return <LoadingScreen />
  return <ShellRoutes signedIn />
}

export default function App() {
  if (!supabaseConfigured) return <ShellRoutes signedIn={false} />
  return (
    <AuthProvider>
      <SessionRoutes />
    </AuthProvider>
  )
}
