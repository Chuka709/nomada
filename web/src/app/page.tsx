import { redirect } from 'next/navigation';

// Нүүр хуудас: юунд анхаарахыг нэг дор харуулна.
export default function Home(): never {
  redirect('/today');
}
