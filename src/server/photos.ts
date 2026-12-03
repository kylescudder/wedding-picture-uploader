import { createServerOnlyFn } from '@tanstack/react-start'
import { eq } from 'drizzle-orm'

import { db } from '@/server/db'
import { guest, image } from '@/server/db/schema'
import { createPhotoHandler } from './photo-handler'
import { photoStore } from './photo-store'

export const handlePhotoRequest = createServerOnlyFn((request: Request) =>
  createPhotoHandler(photoStore(), {
    async findGuest(id) {
      const [found] = await db
        .select({ id: guest.id, forename: guest.forename })
        .from(guest)
        .where(eq(guest.id, id))
        .limit(1)
      return found ?? null
    },
    async savePhoto({ key, guestId }) {
      const [saved] = await db
        .insert(image)
        .values({ key, guestId })
        .returning()
      const [owner] = await db
        .select({ forename: guest.forename })
        .from(guest)
        .where(eq(guest.id, guestId))
      return { ...saved, uploadedBy: owner?.forename ?? '' }
    }
  })(request)
)
