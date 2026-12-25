import net.ltgt.gradle.errorprone.CheckSeverity
import net.ltgt.gradle.errorprone.errorprone

plugins {
    application
    alias(libs.plugins.errorprone)
    alias(libs.plugins.spotless)
}

group = "mn.nomada"

java {
    toolchain { languageVersion = JavaLanguageVersion.of(21) }
}

repositories { mavenCentral() }

dependencies {
    implementation(platform(libs.netty.bom))
    implementation(libs.netty.handler)
    // epoll (Linux) — 100k холболтод; бусад OS-д NIO руу буцна.
    runtimeOnly(variantOf(libs.netty.epoll) { classifier("linux-x86_64") })
    implementation(libs.netty.epoll)
    implementation(libs.picocli)
    implementation(libs.hdrhistogram)
    // canary: API-ийн JSON (gateway, stream-тэй ижил хувилбар).
    implementation(libs.jackson.databind)
    compileOnly(libs.jspecify)
    testCompileOnly(libs.jspecify)

    errorprone(libs.errorprone.core)
    errorprone(libs.nullaway)

    testImplementation(platform(libs.junit.bom))
    testImplementation(libs.junit.jupiter)
    testRuntimeOnly(libs.junit.launcher)
}

application {
    mainClass = "mn.nomada.sim.Main"
    applicationDefaultJvmArgs = listOf("-XX:+UseZGC", "-XX:+ZGenerational", "-Xms512m", "-Xmx2g")
}

tasks.withType<JavaCompile>().configureEach {
    options.encoding = "UTF-8"
    options.release = 21
    options.compilerArgs.addAll(listOf("-Xlint:all,-processing,-serial", "-Werror"))
    options.errorprone {
        disableWarningsInGeneratedCode = true
        // Netty: close()/writeAndFlush()/schedule()-ийн future-ийн алдааг pipeline
        // (exceptionCaught, channelInactive) барина — хувьсагчид онооход утгагүй.
        disable("FutureReturnValueIgnored")
        check("NullAway", CheckSeverity.ERROR)
        option("NullAway:AnnotatedPackages", "mn.nomada")
        option("NullAway:JSpecifyMode", "true")
    }
}

tasks.test {
    useJUnitPlatform()
    maxHeapSize = "1g"
}

spotless {
    java {
        googleJavaFormat(libs.versions.google.java.format.get())
        target("src/**/*.java")
    }
}
