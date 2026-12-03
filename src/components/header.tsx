import { useRef, useState } from 'react'
import { useGuest } from '@/context/guest'
import { useQueryClient } from '@tanstack/react-query'
import { imagesQueryOptions } from '@/lib/images'
import { toast } from 'sonner'

const maxPhotoBytes = 95 * 1024 * 1024
const plural = (count: number) => `${count} photo${count === 1 ? '' : 's'}`

export default function Header() {
  const { guest } = useGuest()
  const queryClient = useQueryClient()
  const input = useRef<HTMLInputElement>(null)
  const [progress, setProgress] = useState<{ done: number; total: number }>()

  // One photo per request, in order, so a large batch never overloads the
  // server and a failed photo doesn't stop the rest.
  async function upload(files: File[]) {
    if (!guest || !files.length) return
    setProgress({ done: 0, total: files.length })
    let uploaded = 0
    const failures: string[] = []
    for (const [index, file] of files.entries()) {
      try {
        if (file.size > maxPhotoBytes)
          throw new Error('photos must be 95 MB or smaller')
        const response = await fetch('/api/photos', {
          method: 'POST',
          headers: {
            'Content-Type': file.type || 'application/octet-stream',
            'X-Guest-Id': guest.id
          },
          body: file
        })
        if (!response.ok) {
          const { error } = (await response.json().catch(() => ({}))) as {
            error?: string
          }
          throw new Error(error ?? 'upload failed')
        }
        uploaded++
      } catch (error) {
        failures.push(
          `${file.name}: ${error instanceof Error ? error.message : 'upload failed'}`
        )
      }
      setProgress({ done: index + 1, total: files.length })
    }
    setProgress(undefined)
    if (input.current) input.current.value = ''
    if (uploaded) {
      await queryClient.invalidateQueries({
        queryKey: imagesQueryOptions.queryKey
      })
      toast.success(`successfully uploaded ${plural(uploaded)}!`)
    }
    if (failures.length)
      toast.error(`${plural(failures.length)} could not be uploaded`, {
        description: failures.slice(0, 3).join('\n')
      })
  }

  // Only show header actions after guest is set
  const canUpload = Boolean(guest?.forename)

  return (
    <header className='relative overflow-hidden'>
      {/* Header background and content */}
      <div className='bg-primary text-primary-foreground'>
        <div className='mx-auto flex max-w-5xl items-center justify-between gap-4 px-6 py-8'>
          <img
            src='/logo.svg'
            alt='Logo'
            aria-hidden
            width={150}
            height={150}
            className='block h-auto'
            fetchPriority='high'
          />

          {/* Upload button aligned to the right */}
          <div className='shrink-0'>
            {canUpload && (
              <>
                <input
                  ref={input}
                  type='file'
                  accept='image/*'
                  multiple
                  className='sr-only'
                  tabIndex={-1}
                  aria-label='photos to upload'
                  disabled={progress !== undefined}
                  onChange={(event) =>
                    void upload(Array.from(event.target.files ?? []))
                  }
                />
                <button
                  type='button'
                  disabled={progress !== undefined}
                  onClick={() => input.current?.click()}
                  className='min-w-[160px] rounded-full bg-secondary px-4 py-2.5 font-medium whitespace-nowrap text-white backdrop-blur hover:bg-white/25 disabled:opacity-70 sm:px-6'
                >
                  {progress
                    ? `uploading ${progress.done + 1 > progress.total ? progress.total : progress.done + 1} of ${progress.total}`
                    : 'upload'}
                </button>
              </>
            )}
          </div>
        </div>
      </div>

      {/* Wavy divider at the bottom of the header */}
      <div className='pointer-events-none relative -mb-1 select-none'>
        <img
          src='/wave.svg'
          alt='Wave divider'
          aria-hidden
          width={1920}
          height={50}
          className='block h-auto w-full'
          fetchPriority='high'
        />
      </div>
    </header>
  )
}
