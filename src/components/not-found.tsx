import { Link } from '@tanstack/react-router'

export default function NotFound() {
  return (
    <div className='min-h-screen p-8 pt-0 pb-20 sm:p-20 sm:pt-0'>
      <main className='mx-auto w-full max-w-5xl space-y-4 text-center'>
        <h1 className='text-3xl'>this page doesn't exist</h1>
        <p>the address may be mistyped, or the page may have moved</p>
        <Link
          to='/'
          className='mt-4 inline-block rounded-full bg-secondary px-6 py-2.5 font-medium text-white hover:bg-secondary/90'
        >
          back to the wedding photos
        </Link>
      </main>
    </div>
  )
}
