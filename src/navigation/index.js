import { useEffect, useState } from "react";
export function navigate(path) {
  window.location.hash = path;
}
export function useRoute() {
  const read = () => {
    const [path, search = ""] = (location.hash.slice(1) || "/topics").split(
      "?",
    );
    return {
      path,
      parts: path.split("/").filter(Boolean),
      params: new URLSearchParams(search),
    };
  };
  const [route, setRoute] = useState(read);
  useEffect(() => {
    const change = () => {
      setRoute(read());
      window.scrollTo(0, 0);
    };
    window.addEventListener("hashchange", change);
    return () => window.removeEventListener("hashchange", change);
  }, []);
  return route;
}
