import { nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useAuthStore } from '../stores/auth';
import { useAppStore } from '../stores/app';
import { usePageTabsStore } from '../stores/pageTabs';
import { restoreRouteScrollPosition, saveRouteScrollPosition, setRouteScrollAccount, setRouteScrollSavingEnabled, setupRouteScrollPersistence } from '../utils/routeScroll';

/** Account resolution precedes reading-state restoration and persistent route registration. */
export function useReadingSession() {
  const auth = useAuthStore();
  const app = useAppStore();
  const tabs = usePageTabsStore();
  const route = useRoute();
  const router = useRouter();
  const epoch = ref(0);
  let ready = false;
  let currentAccount: string | null = null;
  let switchVersion = 0;
  let unregisterPersistence: (() => void) | undefined;
  const validRoute = (path: string) => {
    try { const resolved = router.resolve(path); return Boolean(resolved.matched.length) && resolved.name !== 'AuthCallback'; }
    catch { return false; }
  };

  watch(() => [auth.initialized, String(auth.user?.uid || 'guest')] as const, async ([initialized, uid]) => {
    if (!initialized || (currentAccount === uid && ready)) return;
    const version = ++switchVersion;
    const previousAccount = currentAccount;
    ready = false;
    if (previousAccount !== null) saveRouteScrollPosition(route.fullPath);
    // router.beforeEach also saves the leaving route. Suppress it until old account DOM
    // is gone, otherwise old content can be written into the newly selected partition.
    setRouteScrollSavingEnabled(false);
    setRouteScrollAccount(uid);
    app.clearFeedDetailContexts();
    const destination = previousAccount === null
      ? tabs.initializeSession(uid, route, validRoute)
      : tabs.switchSession(uid, validRoute);
    currentAccount = uid;
    epoch.value += 1;
    if (destination && destination !== route.fullPath) await router.replace(destination);
    if (version !== switchVersion) return;
    ready = true;
    tabs.syncRoute(route);
    await nextTick();
    if (version === switchVersion) {
      setRouteScrollSavingEnabled(true);
      void restoreRouteScrollPosition(route.fullPath);
    }
  }, { flush: 'sync', immediate: true });

  watch(() => route.fullPath, () => { if (ready) tabs.syncRoute(route); });
  onMounted(() => { unregisterPersistence = setupRouteScrollPersistence(() => route.fullPath); });
  onUnmounted(() => {
    switchVersion += 1;
    unregisterPersistence?.();
    tabs.persistSession();
    setRouteScrollSavingEnabled(true);
  });
  return { epoch };
}
