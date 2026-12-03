import { createFileRoute } from '@tanstack/react-router'
import { db } from '@/server/db'
import { image, guest } from '@/server/db/schema'
import { eq } from 'drizzle-orm'

export const Route = createFileRoute('/api/images')({
  server: {
    handlers: {
      GET: async () => {
        try {
          const images = await db
            .select({
              id: image.id,
              key: image.key,
              guestId: image.guestId,
              uploadedBy: guest.forename
            })
            .from(image)
            .innerJoin(guest, eq(image.guestId, guest.id))
            .orderBy(image.id)

          return Response.json(images)
        } catch {
          console.error('Error fetching images')
          return Response.json(
            { error: 'Failed to fetch images' },
            { status: 500 }
          )
        }
      },
      // Photos are recorded by POST /api/photos once they are stored; this
      // used to accept any URL, so refuse it explicitly.
      POST: () =>
        Response.json(
          { error: 'upload photos with POST /api/photos' },
          { status: 405, headers: { Allow: 'GET' } }
        )
    }
  }
})
