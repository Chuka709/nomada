package org.traccar.storage;

import java.lang.annotation.ElementType;
import java.lang.annotation.Retention;
import java.lang.annotation.RetentionPolicy;
import java.lang.annotation.Target;

/** Nomada shim: Traccar-ийн сангийн тэмдэглэгээ — gateway-д утгагүй, model-д л хэрэгтэй. */
@Target(ElementType.METHOD)
@Retention(RetentionPolicy.RUNTIME)
public @interface QueryIgnore {}
