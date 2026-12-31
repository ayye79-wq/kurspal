import { useEffect, useRef, useState } from "react";
import { getListCoursesQueryKey, useListCourses } from "@workspace/api-client-react";
import { ClerkProvider, RedirectToSignIn, SignIn, SignUp, useClerk, useAuth } from "@clerk/react";
import { MonitoringIdentity } from "./lib/monitoring";
import { dark } from "@clerk/themes";
import { Switch, Route, useLocation, Router as WouterRouter, Redirect } from "wouter";
import { QueryClient, QueryClientProvider, useQueryClient } from "@tanstack/react-query";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import NotFound from "@/pages/not-found";
import { Layout } from "@/components/layout";
import { Onboarding } from "@/components/onboarding";
import { AiConsentModal, useAiConsent } from "@/components/ai-consent-modal";

import Workspace from "@/pages/workspace";
import AssignmentsPage from "@/pages/assignments";
import AssignmentDetail from "@/pages/assignment-detail";
import ToneProfilePage from "@/pages/tone-profile";
import CoursesPage from "@/pages/courses";
import CourseDetailPage from "@/pages/course-detail";
import CheckoutSuccess from "@/pages/checkout-success";
import CheckoutCancel from "@/pages/checkout-cancel";
import PrivacyPage, { TermsPage } from "@/pages/privacy";
import SupportPage from "@/pages/support";
import DeleteAccountPage from "@/pages/delete-account";
import LandingPage from "@/pages/landing";

// The live instance's own key. Deriving it from the page host pointed
// kurspal.com at clerk.kurspal.com, which the instance doesn't serve.
const clerkPubKey = import.meta.env.VITE_CLERK_PUBLISHABLE_KEY;

const clerkProxyUrl = import.meta.env.VITE_CLERK_PROXY_URL;
const basePath = import.meta.env.BASE_URL.replace(/\/$/, "");

function stripBase(path: string): string {
  return basePath && path.startsWith(basePath)
    ? path.slice(basePath.length) || "/"
    : path;
}

if (!clerkPubKey) {
  throw new Error("Missing VITE_CLERK_PUBLISHABLE_KEY");
}

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { retry: 1, refetchOnWindowFocus: false },
  },
});

const clerkAppearance = {
  theme: dark,
  cssLayerName: "clerk",
  options: {
    logoPlacement: "inside" as const,
    logoLinkUrl: basePath || "/",
    logoImageUrl: `${window.location.origin}${basePath}/logo.svg`,
  },
  variables: {
    colorPrimary: "#7c5cfc",
    colorForeground: "#e4e7f0",
    colorMutedForeground: "#bfc1cf",
    colorDanger: "#ef4444",
    colorBackground: "#262434",
    colorInput: "#322f43",
    colorInputForeground: "#e4e7f0",
    colorNeutral: "#443e58",
    fontFamily: "Inter, sans-serif",
    borderRadius: "0.75rem",
  },
  elements: {
    rootBox: "w-full flex justify-center",
    cardBox: "bg-[#2e2b3d] rounded-2xl w-[440px] max-w-full overflow-hidden shadow-2xl border border-[#443e58]",
    card: "!shadow-none !border-0 !bg-transparent !rounded-none",
    footer: "!shadow-none !border-0 !bg-transparent !rounded-none",
    headerTitle: "text-[#e4e7f0]",
    headerSubtitle: "text-[#bfc1cf]",
    socialButtonsBlockButtonText: "text-[#e4e7f0]",
    formFieldLabel: "text-[#c4c8d8]",
    footerActionLink: "text-[#a78bfa] hover:text-[#7c5cfc]",
    footerActionText: "text-[#bfc1cf]",
    dividerText: "text-[#bfc1cf]",
    identityPreviewEditButton: "text-[#a78bfa]",
    formFieldSuccessText: "text-green-400",
    alertText: "text-[#e4e7f0]",
    logoBox: "mb-1",
    logoImage: "h-10 w-10",
    socialButtonsBlockButton: "border-[#443e58] bg-[#322f43] hover:bg-[#3d3952] text-[#e4e7f0]",
    formButtonPrimary: "bg-[#7c5cfc] hover:bg-[#6b4ef0] text-white",
    formFieldInput: "bg-[#322f43] border-[#443e58] text-[#e4e7f0]",
    footerAction: "border-t border-[#443e58]",
    dividerLine: "bg-[#443e58]",
    alert: "bg-[#322f43] border-[#443e58]",
    otpCodeFieldInput: "bg-[#322f43] border-[#443e58] text-[#e4e7f0]",
    formFieldRow: "",
    main: "",
  },
};

function ClerkQueryClientCacheInvalidator() {
  const { addListener } = useClerk();
  const qc = useQueryClient();
  const prevUserIdRef = useRef<string | null | undefined>(undefined);

  useEffect(() => {
    const unsubscribe = addListener(({ user }) => {
      const userId = user?.id ?? null;
      if (prevUserIdRef.current !== undefined && prevUserIdRef.current !== userId) {
        qc.clear();
        // Unsaved work on the Write page belongs to the student who left.
        for (const key of Object.keys(sessionStorage)) if (key.startsWith("kurspal_write_")) sessionStorage.removeItem(key);
      }
      prevUserIdRef.current = userId;
    });
    return unsubscribe;
  }, [addListener, qc]);

  return null;
}

function SignInPage() {
  return (
    <div className="flex min-h-[100dvh] items-center justify-center px-4" style={{ background: "#1e202b" }}>
      <SignIn routing="path" path={`${basePath}/sign-in`} signUpUrl={`${basePath}/sign-up`} />
    </div>
  );
}

function SignUpPage() {
  return (
    <div className="flex min-h-[100dvh] items-center justify-center px-4" style={{ background: "#1e202b" }}>
      <SignUp routing="path" path={`${basePath}/sign-up`} signInUrl={`${basePath}/sign-in`} />
    </div>
  );
}

function AuthenticatedApp() {
  const { isLoaded, isSignedIn } = useAuth();
  const [location] = useLocation();
  const [onboarded, setOnboarded] = useState(() => !!localStorage.getItem("kurspal_onboarded"));
  const { accepted: aiConsented, accept: acceptAi } = useAiConsent();
  const qc = useQueryClient();
  // The welcome steps are for new students, not for someone's second device.
  const [isNew, setIsNew] = useState(false);
  const { data: courses, isError: coursesFailed } = useListCourses({
    query: { enabled: !!isSignedIn && !onboarded, queryKey: getListCoursesQueryKey() },
  });
  useEffect(() => {
    if (onboarded || isNew || !courses) return;
    if (courses.length === 0) return setIsNew(true);
    localStorage.setItem("kurspal_onboarded", "1");
    setOnboarded(true);
  }, [onboarded, isNew, courses]);

  const spinner = (
    <div className="flex min-h-[100dvh] items-center justify-center" style={{ background: "#1e202b" }}>
      <div className="w-6 h-6 rounded-full border-2 border-[#7c5cfc] border-t-transparent animate-spin" />
    </div>
  );

  if (!isLoaded) {
    // New visitors already see the homepage the server sent; keep it instead of flashing a spinner.
    // Clerk sets __client_uat to a non-zero time while someone is signed in.
    const hasSession = /(?:^|;\s*)__client_uat(?:_\w+)?=[1-9]/.test(document.cookie);
    if (location === "/" && !hasSession) return <LandingPage />;
    return spinner;
  }

  if (!isSignedIn) {
    const cleanPath = location.split("?")[0].replace(/\/$/, "") || "/";
    if (cleanPath === "" || cleanPath === "/") {
      return <LandingPage />;
    }
    // Nothing in the app can be loaded or saved without an account. Clerk brings them back here after.
    return <RedirectToSignIn />;
  }

  if (!onboarded && isNew) {
    return (
      <>
        <AiConsentModal open={!aiConsented} onAccept={acceptAi} />
        <Onboarding
          onComplete={() => {
            qc.invalidateQueries({ queryKey: getListCoursesQueryKey() });
            setOnboarded(true);
          }}
        />
      </>
    );
  }
  if (!onboarded && !coursesFailed) return spinner;

  return (
    <>
      <AiConsentModal open={!aiConsented} onAccept={acceptAi} />
      <Layout>
        <Switch>
          <Route path="/" component={CoursesPage} />
          <Route path="/courses" component={CoursesPage} />
          <Route path="/courses/:id" component={CourseDetailPage} />
          <Route path="/workspace" component={Workspace} />
          <Route path="/assignments" component={AssignmentsPage} />
          <Route path="/assignments/:id" component={AssignmentDetail} />
          <Route path="/tone-profile" component={ToneProfilePage} />
          <Route path="/checkout/success" component={CheckoutSuccess} />
          <Route path="/checkout/cancel" component={CheckoutCancel} />
          <Route component={NotFound} />
        </Switch>
      </Layout>
    </>
  );
}

function ClerkProviderWithRoutes() {
  const [, setLocation] = useLocation();

  return (
    <ClerkProvider
      publishableKey={clerkPubKey}
      proxyUrl={clerkProxyUrl}
      appearance={clerkAppearance}
      signInUrl={`${basePath}/sign-in`}
      signUpUrl={`${basePath}/sign-up`}
      localization={{
        signIn: { start: { title: "Welcome back to Kurspal", subtitle: "Sign in to continue studying" } },
        signUp: { start: { title: "Create your Kurspal account", subtitle: "Your AI study companion awaits" } },
      }}
      routerPush={(to) => setLocation(stripBase(to))}
      routerReplace={(to) => setLocation(stripBase(to), { replace: true })}
    >
      <QueryClientProvider client={queryClient}>
        <ClerkQueryClientCacheInvalidator />
        <MonitoringIdentity />
        <TooltipProvider>
          <Toaster />
          <Switch>
            <Route path="/sign-in/*?" component={SignInPage} />
            <Route path="/sign-up/*?" component={SignUpPage} />
            <Route path="/privacy" component={PrivacyPage} />
            <Route path="/terms" component={TermsPage} />
            <Route path="/support" component={SupportPage} />
            <Route path="/delete-account" component={DeleteAccountPage} />
            <Route component={AuthenticatedApp} />
          </Switch>
        </TooltipProvider>
      </QueryClientProvider>
    </ClerkProvider>
  );
}

function App() {
  return (
    <WouterRouter base={basePath}>
      <ClerkProviderWithRoutes />
    </WouterRouter>
  );
}

export default App;
