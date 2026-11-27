// story: P19-05 · "/" opens the signed-in home until the public landing page (23 §2) exists.
import { redirect } from 'next/navigation';

export default function Root() {
  redirect('/home');
}
