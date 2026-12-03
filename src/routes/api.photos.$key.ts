import { createFileRoute } from '@tanstack/react-router'

import { handlePhotoRequest } from '@/server/photos'

export const Route = createFileRoute('/api/photos/$key')({
  server: {
    handlers: {
      GET: ({ request }) => handlePhotoRequest(request),
      HEAD: ({ request }) => handlePhotoRequest(request)
    }
  }
})
