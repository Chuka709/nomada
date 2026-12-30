// iOS, Android: store-ийн хувилбарт (M10) хэрэгжинэ.
type Tell = (language: string) => Promise<void>;
export const savedLanguage = (): string | null => null;
export const tellWorker: Tell = () => Promise.resolve();
export const changeLanguage: Tell = () => Promise.resolve();
export const markPage: (language: string, title: string) => void = () => undefined;
