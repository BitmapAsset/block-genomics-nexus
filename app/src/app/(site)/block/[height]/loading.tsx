/**
 * The block page while it streams: a dark skeleton of the hero box and the
 * three cards in their real sizes, so the page does not jump when it arrives.
 * Still, like the rest of the page above the fold: nothing animates on load.
 */
export default function BlockLoading() {
  return (
    <main className="bp-dark bg-bg-primary" aria-busy="true">
      <div className="mx-auto max-w-[1200px] px-4 pb-10 pt-4 md:px-10 md:pb-16 md:pt-6">
        <div className="h-11" />
        <div
          className="mt-4 grid gap-6 md:rounded-[28px] md:border md:border-line-1 md:p-8 min-[840px]:grid-cols-[minmax(0,1fr)_minmax(280px,44%)] min-[840px]:items-center min-[840px]:gap-8 min-[1200px]:grid-cols-[minmax(0,1fr)_576px] min-[1200px]:gap-10 min-[1200px]:p-10"
          data-testid="block-loading-hero"
        >
          <div className="min-w-0">
            <div className="h-4 w-56 max-w-full rounded-full bg-surface-2" />
            <div className="mt-2 h-[46px] w-56 max-w-full rounded-[14px] bg-surface-2 sm:h-[57px] sm:w-64 md:mt-3 md:h-[68px] md:w-72 min-[1200px]:h-[91px] min-[1200px]:w-96" />
            <div className="mt-2 h-6 w-40 rounded-full bg-surface-2 md:mt-3" />
            <div className="mt-4 flex flex-wrap gap-2 md:mt-5">
              <div className="h-[30px] w-44 rounded-full bg-surface-2" />
              <div className="h-[30px] w-36 rounded-full bg-surface-2" />
            </div>
            <div className="mt-3 h-5 w-64 max-w-full rounded-full bg-surface-2 md:mt-4" />
            <div className="mt-5 flex flex-wrap items-center gap-3 md:mt-7">
              <div className="h-[52px] w-48 rounded-full bg-surface-2 md:h-[56px]" />
              <div className="h-[48px] w-24 rounded-full bg-surface-2" />
            </div>
            <div className="mt-3 h-4 w-40 rounded-full bg-surface-2" />
          </div>
          <div className="-mx-4 aspect-square bg-[#1d1c2e] md:mx-auto md:w-full md:max-w-[576px] md:rounded-[28px] min-[840px]:mx-0" />
        </div>
        <div className="mt-6 grid gap-[14px] md:mt-8 md:gap-5 min-[840px]:grid-cols-2 min-[1200px]:grid-cols-3">
          {[0, 1, 2].map((i) => (
            <div key={i} className="h-[320px] rounded-[20px] border border-line-1 bg-surface-1" data-testid="block-loading-card" />
          ))}
        </div>
        <span className="sr-only">Loading the block</span>
      </div>
    </main>
  );
}
