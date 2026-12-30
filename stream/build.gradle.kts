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
    implementation(libs.kafka.clients)
    implementation(libs.kafka.streams)
    implementation(libs.protobuf.java)
    implementation(libs.valkey.java)
    implementation(libs.jackson.databind)
    implementation(libs.picocli)
    implementation(libs.postgresql)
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
    testImplementation(libs.kafka.streams.test.utils)
    testImplementation(libs.testcontainers.core)
    testImplementation(libs.testcontainers.junit)
    testImplementation(libs.testcontainers.kafka)
    testRuntimeOnly(libs.junit.launcher)
    testRuntimeOnly(libs.slf4j.simple)
}

application {
    mainClass = "mn.nomada.stream.Main"
    applicationDefaultJvmArgs =
        listOf(
            "-XX:+UseZGC",
            "-XX:+ZGenerational",
            "-Xms512m",
            "-Xmx512m",
            // Kafka клиентийн INFO лог (rebalance, config dump) маш их — зөвхөн WARN+.
            "-Dorg.slf4j.simpleLogger.log.org.apache.kafka=warn",
        )
}

tasks.withType<JavaCompile>().configureEach {
    options.encoding = "UTF-8"
    options.release = 21
    options.compilerArgs.addAll(listOf("-Xlint:all,-processing,-serial", "-Werror"))
    options.errorprone {
        disableWarningsInGeneratedCode = true
        // protoc-ийн үүсгэсэн код.
        excludedPaths = ".*/build/generated/.*"
        check("NullAway", CheckSeverity.ERROR)
        option("NullAway:AnnotatedPackages", "mn.nomada.stream")
        option("NullAway:JSpecifyMode", "true")
    }
}

tasks.test {
    useJUnitPlatform()
    maxHeapSize = "1g"
    // Valkey-тэй интеграцийн тест Docker шаардана; байхгүй бол алгасна (@Testcontainers(disabledWithoutDocker)).
    systemProperty("org.slf4j.simpleLogger.defaultLogLevel", "warn")
    // Анхааруулгын ачааллын хэмжилт (~2 мин, CI-д ажиллахгүй): ./gradlew test -Dalerts.load=true --tests "*AlertsKafka*"
    System.getProperty("alerts.load")?.let { systemProperty("alerts.load", it) }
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
            "mn.nomada.stream.alerts.Evaluator*",
            "mn.nomada.stream.alerts.Zone*",
            "mn.nomada.stream.alerts.Sensor*",
            "mn.nomada.stream.alerts.UnitState*",
            "mn.nomada.stream.alerts.OutageGuard*",
            "mn.nomada.stream.quality.QualityFilter*",
            "mn.nomada.stream.routes.StopTracker*",
            "mn.nomada.stream.routes.UnitProgress*",
            "mn.nomada.stream.dedupe.DedupeKey*",
        )
    args(
        "--targetClasses", targets.joinToString(","),
        "--targetTests", "mn.nomada.stream.*Test",
        "--excludedClasses", "*Test,*Test$*",
        // Docker, RocksDB, fuzz ашигладаг тест mutant бүрд давтахад хэт удаан.
        "--excludedTestClasses", "*IntegrationTest,*TopologyTest",
        "--sourceDirs", "src/main/java",
        "--reportDir", layout.buildDirectory.dir("reports/mutation").get().asFile.path,
        "--outputFormats", "HTML,XML",
        "--timestampedReports=false",
        "--threads", System.getProperty("mutation.threads") ?: "2",
        // Гацсан mutant бүрд JVM шинээр асдаг: хөнгөн тохиргоогүй бол компьютерийг дүүргэнэ.
        "--jvmArgs", "-Xmx512m,-XX:+UseSerialGC,-XX:TieredStopAtLevel=1",
    )
}
