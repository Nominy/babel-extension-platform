import * as React from "react";
import * as ReactDOM from "react-dom";
import * as jsxRuntime from "react/jsx-runtime";
import { create as createZustandStore } from "zustand";
import type { QueryClient } from "@tanstack/react-query";
import { createNavigationAdapter, createTrpcFacade, navigateRecovered, type ScenarioAudioTransport, type ScenarioState } from "./scenario-client";
import adapterMapping from "./generated/adapterMapping.json";

type AdapterContext = {
  queryClient: QueryClient;
  scenario: ScenarioState;
  audioTransport: ScenarioAudioTransport;
  loadModule: <T>(id: string) => T;
};

function NextImageAdapter(props: Omit<React.ImgHTMLAttributes<HTMLImageElement>, "src"> & {
  src?: string | { src: string; width?: number; height?: number };
  priority?: boolean;
  unoptimized?: boolean;
  fill?: boolean;
  quality?: number;
}) {
  const { priority, unoptimized: _unoptimized, fill, quality: _quality, src, style, ...imageProps } = props;
  const image = typeof src === "object" ? src : { src };
  return jsxRuntime.jsx("img", {
    ...image,
    ...imageProps,
    loading: priority ? "eager" : imageProps.loading,
    style: fill ? { position: "absolute", inset: 0, width: "100%", height: "100%", ...style } : style,
  });
}

type NextLinkProps = Omit<React.AnchorHTMLAttributes<HTMLAnchorElement>, "href"> & {
  href: string;
  as?: string;
  replace?: boolean;
  scroll?: boolean;
  shallow?: boolean;
  passHref?: boolean;
  prefetch?: boolean | "auto" | null;
  legacyBehavior?: boolean;
  unstable_dynamicOnHover?: boolean;
  onNavigate?: (event: { preventDefault: () => void }) => void;
  ref?: React.Ref<HTMLAnchorElement>;
};

// Native next/link dispatches into the Next app router, which the recreation does not host.
// This keeps its anchor and click contract, routing local links through the recovered location.
function NextLinkAdapter(props: NextLinkProps) {
  const { href, as, replace, scroll: _scroll, shallow: _shallow, passHref: _passHref, prefetch: _prefetch,
    legacyBehavior, unstable_dynamicOnHover: _dynamicOnHover, onNavigate, onClick, ...anchorProps } = props;
  if (legacyBehavior) throw new Error("Recovered next/link does not support legacyBehavior");
  if (typeof href !== "string" || (as !== undefined && typeof as !== "string")) {
    throw new Error(`Recovered next/link supports string hrefs only: ${JSON.stringify(href)}`);
  }
  const destination = as ?? href;
  return jsxRuntime.jsx("a", {
    ...anchorProps,
    href: destination,
    onClick: (event: React.MouseEvent<HTMLAnchorElement>) => {
      onClick?.(event);
      if (event.defaultPrevented) return;
      const anchor = event.currentTarget;
      const target = anchor.getAttribute("target");
      if ((target && target !== "_self") || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey
        || event.button === 1 || anchor.hasAttribute("download")) return;
      if (new URL(destination, window.location.href).origin !== window.location.origin) {
        if (replace) {
          event.preventDefault();
          window.location.replace(destination);
        }
        return;
      }
      event.preventDefault();
      let prevented = false;
      onNavigate?.({ preventDefault: () => { prevented = true; } });
      if (!prevented) navigateRecovered(destination, replace);
    },
  });
}

export function createRecoveredAdapters({ queryClient, scenario, audioTransport, loadModule }: AdapterContext) {
  const workerStore = createZustandStore<{
    worker: ScenarioState["worker"] | undefined;
    shareCode: string | undefined;
    setWorker: (worker: ScenarioState["worker"] | undefined) => void;
    setShareCode: (shareCode: string | undefined) => void;
  }>((set) => ({
    worker: scenario.worker,
    shareCode: undefined,
    setWorker: (worker) => set({ worker }),
    setShareCode: (shareCode) => set({ shareCode }),
  }));
  const navigation = createNavigationAdapter(scenario, queryClient);
  const roles = {
    jsxRuntime,
    react: React,
    reactDom: ReactDOM,
    worker: { J: workerStore },
    nextImage: { default: NextImageAdapter },
    nextLink: { __esModule: true, default: NextLinkAdapter },
    navigation,
    trpc: createTrpcFacade(queryClient, audioTransport,
      () => loadModule<{ hT: unknown }>(adapterMapping.nativeModules.queryCore).hT),
    // Keep the native analytics context/hook, without importing live SDK providers.
    analytics: {
      get st() { return loadModule<{ s: unknown }>(adapterMapping.nativeModules.analyticsContext).s; },
      get yP() { return loadModule<{ y: unknown }>(adapterMapping.nativeModules.analyticsContext).y; },
    },
  };
  return Object.fromEntries(Object.entries(adapterMapping.roles).flatMap(([name, role]) =>
    role.ids.map(id => [id, roles[name as keyof typeof roles]])));
}
