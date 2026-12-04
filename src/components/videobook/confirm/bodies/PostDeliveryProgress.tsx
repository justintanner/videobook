import { Check } from 'lucide-react'
import type { PostView } from '../../../../../server/src/posts/post-contract'
import { postDeliveryStages } from '@/videobook/post-delivery-review'

export function PostDeliveryProgress({ post }: { post: PostView }) {
  return (
    <ol className="post-delivery-progress" aria-label="Post progress">
      {postDeliveryStages(post).map(stage => (
        <li
          key={stage.id}
          className={`post-delivery-progress-${stage.state}`}
          aria-current={stage.state === 'current' ? 'step' : undefined}
        >
          {stage.state === 'done'
            ? <Check size={14} strokeWidth={2.5} aria-hidden="true" />
            : <span className="post-delivery-progress-mark" aria-hidden="true" />}
          {stage.label}
          {stage.state === 'done' && <span className="sr-only">, done</span>}
        </li>
      ))}
    </ol>
  )
}
