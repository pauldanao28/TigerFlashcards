"use client";
import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { createProfileNameScope, profileNameFor, saveProfileName, type ProfileNameSnapshot } from "@/lib/profileName";
import { supabase, PW_RECOVERY_KEY } from "@/lib/supabase";
import { User } from "@supabase/supabase-js";

interface AuthContextType {
  user: User | null;
  loading: boolean;
  profileName: string | null;
  rememberProfileName: (userId: string, name: string | null) => void;
}

const AuthContext = createContext<AuthContextType>({
  user: null,
  loading: true,
  profileName: null,
  rememberProfileName: () => {},
});

export const AuthProvider = ({ children }: { children: React.ReactNode }) => {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [profileIdentity, setProfileIdentity] = useState<ProfileNameSnapshot | null>(null);
  const profileScope = useRef(createProfileNameScope()).current;
  const setAuthenticatedUser = useCallback((next: User | null) => {
    if (profileScope.switchUser(next?.id ?? null)) setProfileIdentity(null);
    setUser(next);
  }, [profileScope]);

  const rememberProfileName = useCallback((userId: string, name: string | null) => {
    if (!profileScope.invalidateFor(userId)) return;
    setProfileIdentity(saveProfileName(userId, name));
  }, [profileScope]);

  // Resolve the canonical username independently as soon as auth is known.
  // A verified same-user cache paints synchronously while the one small query runs.
  useEffect(() => {
    const userId = user?.id;
    if (!userId) return;
    const ticket = profileScope.begin(userId);
    if (!ticket) return;
    let cancelled = false;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);
    void (async () => {
      try {
        const { data, error } = await supabase.from("profiles")
          .select("full_name")
          .eq("id", userId)
          .abortSignal(controller.signal)
          .maybeSingle();
        if (cancelled || controller.signal.aborted || error || !data || !profileScope.accepts(ticket)) return;
        setProfileIdentity(saveProfileName(userId, data.full_name ?? null));
      } catch (error) {
        if (!cancelled && !controller.signal.aborted) console.warn("Profile name unavailable:", error);
      } finally {
        clearTimeout(timer);
      }
    })();
    return () => {
      cancelled = true;
      clearTimeout(timer);
      controller.abort();
    };
  }, [user?.id, profileScope]);

  useEffect(() => {
    // 1. Check active sessions on load
    const getSession = async () => {
      const timeout = setTimeout(() => setLoading(false), 5000);
      try {
        // A brand-new signup's email confirmation link redirects here (no
        // emailRedirectTo override is passed to signUp, so it lands on the
        // project's default Site URL) carrying ?code=... if the project's
        // auth flow is PKCE — same as Google/Facebook sign-in needing an
        // explicit exchangeCodeForSession (/auth/callback) and password
        // recovery needing the same fix on /update-password. The plain
        // client's detectSessionInUrl only auto-handles the legacy implicit
        // flow's #access_token= hash, never a PKCE code — without this, a
        // freshly-confirmed account lands here with no session ever
        // established, sees the logged-out Welcome screen instead of the
        // app, and has no way in short of realizing they need to manually
        // log in again with the password they just set.
        // /update-password exchanges its own recovery ?code= — exchanging it here
        // too would race it for the same one-time code, and the loser fails.
        const code = new URLSearchParams(window.location.search).get("code");
        if (code && window.location.pathname !== "/update-password") {
          const { data, error } = await supabase.auth.exchangeCodeForSession(code);
          if (!error) {
            setAuthenticatedUser(data.session?.user ?? null);
            window.history.replaceState({}, "", window.location.pathname);
            return;
          }
          console.error("Email-confirmation code exchange failed:", error.message);
        }

        const {
          data: { session },
        } = await supabase.auth.getSession();
        setAuthenticatedUser(session?.user ?? null);

        // A reset link whose redirect wasn't allowed lands on the Site URL instead
        // of /update-password — the user is signed in by the link but would never
        // see the form to actually set a new password. Send them there.
        let recovering = false;
        try {
          recovering = sessionStorage.getItem(PW_RECOVERY_KEY) === "1";
        } catch {}
        if (session && recovering && window.location.pathname !== "/update-password") {
          window.location.replace("/update-password");
          return;
        }
      } finally {
        clearTimeout(timeout);
        setLoading(false);
      }
    };

    getSession();

    // 2. Listen for changes (login/logout)
    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, session) => {
      setAuthenticatedUser(session?.user ?? null);
      setLoading(false);
    });

    return () => subscription.unsubscribe();
  }, [setAuthenticatedUser]);

  return (
    <AuthContext.Provider value={{ user, loading, profileName: profileNameFor(user?.id ?? null, profileIdentity), rememberProfileName }}>
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => useContext(AuthContext);
