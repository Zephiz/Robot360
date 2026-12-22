val local = java.util.Properties().apply {
    rootProject.file("local.properties").takeIf { it.exists() }?.inputStream()?.use { load(it) }
}

allprojects {
    repositories {
        google()
        mavenCentral()
        // The licensed Insta360 SDK, used by the x5 flavor only. Its login stays in local.properties, outside Git.
        maven {
            url = uri("https://androidsdk.insta360.com/repository/maven-public/")
            credentials {
                username = local.getProperty("insta360.user", "")
                password = local.getProperty("insta360.password", "")
            }
            content {
                includeGroupByRegex("com\\.arashivision.*")
                includeGroupByRegex("com\\.insta360.*")
                includeGroupByRegex("com\\.tencent.*")
            }
        }
    }
}

val newBuildDir: Directory =
    rootProject.layout.buildDirectory
        .dir("../../build")
        .get()
rootProject.layout.buildDirectory.value(newBuildDir)

subprojects {
    val newSubprojectBuildDir: Directory = newBuildDir.dir(project.name)
    project.layout.buildDirectory.value(newSubprojectBuildDir)
}
subprojects {
    project.evaluationDependsOn(":app")
}

tasks.register<Delete>("clean") {
    delete(rootProject.layout.buildDirectory)
}
