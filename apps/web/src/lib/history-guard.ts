type Interceptor = (event: PopStateEvent) => void;

const interceptors: Interceptor[] = [];

if (typeof window !== "undefined") {
  window.addEventListener("popstate", (event) => {
    // The most recent guard answers: it belongs to what is on top.
    interceptors.at(-1)?.(event);
  });
}

/** See a history move before the router does; `stopImmediatePropagation` hides it. */
export function interceptPopState(interceptor: Interceptor): () => void {
  interceptors.push(interceptor);
  return () => {
    const index = interceptors.lastIndexOf(interceptor);
    if (index >= 0) interceptors.splice(index, 1);
  };
}
