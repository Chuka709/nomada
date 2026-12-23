// «Замын N» тэмдэг (docs/brand). Зураг хэлбэрээр: svg сан нэмэхгүй.
import { Image, useColorScheme } from 'react-native';
import dark from '../assets/mark-dark.png';
import light from '../assets/mark-color.png';

export function Mark({ size }: { size: number }) {
  return (
    <Image source={useColorScheme() === 'dark' ? dark : light} style={{ width: size, height: size }} alt="Nomada" />
  );
}
