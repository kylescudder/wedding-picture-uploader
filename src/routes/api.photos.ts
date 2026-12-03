import { createFileRoute } from '@tanstack/react-router'

import { handlePhotoRequest } from '@/server/photos'

export const Route = createFileRoute('/api/photos')({
  server: {
    handlers: {
      POST: ({ request }) => handlePhotoRequest(request)
    }
  }
})
