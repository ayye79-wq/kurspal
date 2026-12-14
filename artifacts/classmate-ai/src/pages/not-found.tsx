const basePath = import.meta.env.BASE_URL.replace(/\/$/, "");

export default function NotFound() {
  return (
    <main className="min-h-[70vh] flex flex-col items-center justify-center px-6 text-center">
      <p className="text-sm font-semibold text-violet-400 mb-2">404</p>
      <h1 className="text-2xl font-bold text-foreground mb-2">We can't find that page</h1>
      <p className="text-sm text-muted-foreground mb-6">The link may be old, or the address may have a typo.</p>
      <a href={`${basePath}/`} className="rounded-xl bg-violet-600 hover:bg-violet-500 text-white text-sm font-semibold px-5 py-2.5">
        Go to the homepage
      </a>
    </main>
  );
}
