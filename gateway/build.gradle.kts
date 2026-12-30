import net.ltgt.gradle.errorprone.CheckSeverity
import net.ltgt.gradle.errorprone.errorprone

plugins {
    application
    alias(libs.plugins.errorprone)
    alias(libs.plugins.spotless)
    alias(libs.plugins.protobuf)
}

group = "mn.nomada"

java {
    toolchain { languageVersion = JavaLanguageVersion.of(21) }
}

repositories { mavenCentral() }

// Гэрээ: schemas/proto-оос Java-г build бүрд үүсгэнэ (commit хийхгүй, CLAUDE.md дүрэм 7).
sourceSets {
    main {
        proto { srcDir("../schemas/proto") }
    }
}

protobuf {
    protoc { artifact = libs.protoc.get().toString() }
}

dependencies {
    implementation(project(":traccar"))
    implementation(platform(libs.netty.bom))
    implementation(libs.netty.handler)
    // epoll (Linux) — 100k холболтод; бусад OS-д NIO руу буцна.
    runtimeOnly(variantOf(libs.netty.epoll) { classifier("linux-x86_64") })
    implementation(libs.netty.epoll)
    implementation(libs.kafka.clients)
    implementation(libs.protobuf.java)
    implementation(libs.picocli)
    implementation(libs.hdrhistogram)
    implementation(libs.micrometer.core)
    implementation(libs.micrometer.prometheus)
    implementation(libs.slf4j.api)
    runtimeOnly(libs.slf4j.simple)
    compileOnly(libs.jspecify)
    testCompileOnly(libs.jspecify)

    errorprone(libs.errorprone.core)
    errorprone(libs.nullaway)

    testImplementation(platform(libs.junit.bom))
    testImplementation(libs.junit.jupiter)
    testImplementation(libs.archunit)
    testImplementation(libs.jazzer.junit)
    testImplementation(libs.testcontainers.kafka)
    testImplementation(libs.testcontainers.junit)
    testRuntimeOnly(libs.junit.launcher)
    testRuntimeOnly(libs.slf4j.simple)
}

application {
    mainClass = "mn.nomada.gateway.Main"
    applicationDefaultJvmArgs = listOf("-XX:+UseZGC", "-XX:+ZGenerational", "-Xms1g", "-Xmx1g")
}

tasks.withType<JavaCompile>().configureEach {
    options.encoding = "UTF-8"
    options.release = 21
    options.compilerArgs.addAll(listOf("-Xlint:all,-processing,-serial", "-Werror"))
    options.errorprone {
        disableWarningsInGeneratedCode = true
        // protoc-ийн үүсгэсэн код.
        excludedPaths = ".*/build/generated/.*"
        // Netty: close()/writeAndFlush()-ийн future-ийн алдааг pipeline (exceptionCaught,
        // channelInactive) барина — хувьсагчид онооход утгагүй.
        disable("FutureReturnValueIgnored")
        check("NullAway", CheckSeverity.ERROR)
        option("NullAway:AnnotatedPackages", "mn.nomada.gateway")
        option("NullAway:JSpecifyMode", "true")
    }
}

tasks.test {
    useJUnitPlatform()
    maxHeapSize = "1g"
    // Kafka-тай интеграцийн тест Docker шаардана; байхгүй бол алгасна (@Testcontainers(disabledWithoutDocker)).
    systemProperty("org.slf4j.simpleLogger.defaultLogLevel", "warn")
}

spotless {
    java {
        googleJavaFormat(libs.versions.google.java.format.get())
        target("src/**/*.java")
    }
}

// Mutation тест (docs/14): кодод алдаа оруулж, тест барьж байгааг хэмжинэ. ./gradlew mutation; тайлан build/reports/mutation.
val pitest = configurations.create("pitest")

dependencies {
    "pitest"(libs.pitest.cli)
    "pitest"(libs.pitest.junit5)
}

tasks.register<JavaExec>("mutation") {
    description = "Чухал модулийн mutation тест (PIT)"
    group = "verification"
    dependsOn(tasks.testClasses)
    classpath = pitest + sourceSets.test.get().runtimeClasspath
    mainClass = "org.pitest.mutationtest.commandline.MutationCoverageReport"
    val targets =
        listOf(
            "mn.nomada.gateway.pipeline.FrameGate*",
            "mn.nomada.gateway.pipeline.ProtocolPipeline*",
            "mn.nomada.gateway.pipeline.DeviceResolver*",
            "mn.nomada.gateway.kafka.KafkaRecordSink*",
        )
    args(
        "--targetClasses", targets.joinToString(","),
        "--targetTests", "mn.nomada.gateway.*Test",
        "--excludedClasses", "*Test,*Test$*",
        // Docker, RocksDB, fuzz ашигладаг тест mutant бүрд давтахад хэт удаан.
        "--excludedTestClasses", "*EndToEndTest,*FuzzTest,*ArchitectureTest",
        "--sourceDirs", "src/main/java",
        "--reportDir", layout.buildDirectory.dir("reports/mutation").get().asFile.path,
        "--outputFormats", "HTML,XML",
        "--timestampedReports=false",
        "--threads", System.getProperty("mutation.threads") ?: "2",
        // Гацсан mutant бүрд JVM шинээр асдаг: хөнгөн тохиргоогүй бол компьютерийг дүүргэнэ.
        "--jvmArgs", "-Xmx512m,-XX:+UseSerialGC,-XX:TieredStopAtLevel=1",
    )
}
