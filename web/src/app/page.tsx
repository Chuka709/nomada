import { redirect } from 'next/navigation';

// Шат 0: нүүр хуудас = газрын зураг.
export default function Home(): never {
  redirect('/map');
}
